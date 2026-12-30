import { ensureOrganizationDefaults } from '@/lib/demo/organization-defaults';
import { guardOrganizationOperation } from './auth/organization-guard';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware, getSessionFromCtx, setShouldSkipSessionRefresh } from 'better-auth/api';
import { anonymous, jwt, organization } from 'better-auth/plugins';
import { stripe as stripePlugin } from '@better-auth/stripe';
import { dash, sentinel } from '@better-auth/infra';
import Stripe from 'stripe';
import { and, eq, isNull, or } from 'drizzle-orm';
import { createCachedAsyncFactory } from '@dory/auth-core';
import type { PostgresDBClient } from '@dory/shared';
import { getDBService } from '@dory/database';
import { getClient } from '@dory/database/postgres/client';
import { getDatabaseProvider } from '@dory/database/provider';
import { schema } from '@dory/database/schema';
import { sendEmail } from './email';
import { parseEnvFlag } from './env';
import { resolveOrganizationIdForSession, shouldCreateDefaultOrganization } from './auth/migration-state';
import { createProvisionedOrganization } from './auth/organization-provisioning';
import { translate } from '@dory/i18n/translate';
import { getServerLocale } from '@dory/i18n/server';
import { getDesktopProtocolSchemeForServer, isBillingEnabledForServer, isDesktopRuntime } from '@dory/shared/runtime';
import { organizationAc, organizationRoles } from './auth/organization-ac';
import { canManageOrganizationBilling } from './billing/authz';
import { buildDefaultOrganizationValues, linkAnonymousOrganizationToUser } from './auth/anonymous';
import { isAnonymousUser } from './auth/anonymous-user';
import { appendClearAnonymousRecoveryCookieHeader } from './auth/anonymous-recovery';
import { createElectronEmailVerificationState } from './auth/electron-email-verification';
import { ensureConfiguredInitUser } from './auth/init-user';
import { isDesktopAuthRequest, PERMANENT_SESSION_EXPIRES_AT, resolveSessionLifetime, SESSION_REFRESH_AGE_SECONDS, WEB_SESSION_TTL_SECONDS } from './auth/session-lifetime';

const REQUIRE_EMAIL_VERIFICATION = parseEnvFlag(process.env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION);

type AuthUser = {
    name?: string | null;
    id: string;
    email: string | null;
    emailVerified: boolean;
    isAnonymous?: boolean;
};

type SessionWithActiveOrganization = {
    userId: string;
    activeOrganizationId?: string | null;
};

function withElectronEmailVerificationState(url: string, user: { id: string; email: string }): string {
    try {
        const verificationUrl = new URL(url);
        const callbackURL = verificationUrl.searchParams.get('callbackURL');
        if (!callbackURL) return url;

        const callbackUrl = new URL(callbackURL, verificationUrl.origin);
        if (callbackUrl.pathname !== '/api/electron/auth/finalize') return url;

        const state = createElectronEmailVerificationState({
            userId: user.id,
            email: user.email,
        });
        if (!state) {
            throw new Error('missing_electron_email_verification_state_secret');
        }

        callbackUrl.pathname = '/api/electron/auth/finalize-email-verification';
        callbackUrl.search = '';
        callbackUrl.searchParams.set('state', state);
        verificationUrl.searchParams.set('callbackURL', callbackUrl.toString());

        return verificationUrl.toString();
    } catch (error) {
        if (error instanceof Error && error.message === 'missing_electron_email_verification_state_secret') {
            throw error;
        }
        return url;
    }
}

function createAuth() {
    return (async () => {
        const db = (await getClient()) as PostgresDBClient;
        const provider = getDatabaseProvider() === 'pglite' ? 'pg' : 'pg';
        const isDesktop = isDesktopRuntime();
        const desktopOrigin =
            process.env.DORY_ELECTRON_ORIGIN?.trim() || process.env.NEXT_PUBLIC_DORY_ELECTRON_ORIGIN?.trim() || (isDesktop ? `http://127.0.0.1:${process.env.PORT ?? 3000}` : '');
        const publicAuthBaseUrl = process.env.BETTER_AUTH_URL?.trim() || desktopOrigin || null;
        const betterAuthApiKey = process.env.BETTER_AUTH_API_KEY?.trim() || undefined;
        const betterAuthApiUrl = process.env.BETTER_AUTH_API_URL?.trim() || undefined;
        const betterAuthKvUrl = process.env.BETTER_AUTH_KV_URL?.trim() || undefined;
        const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
        const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
        const stripeProMonthlyPriceId = process.env.STRIPE_PRO_MONTHLY_PRICE_ID?.trim() || '';
        const stripeBillingEnabled = isBillingEnabledForServer();
        const stripeClient = stripeBillingEnabled ? new Stripe(stripeSecretKey) : null;
        const betterAuthInfraOptions = {
            ...(betterAuthApiKey ? { apiKey: betterAuthApiKey } : {}),
            ...(betterAuthApiUrl ? { apiUrl: betterAuthApiUrl } : {}),
            ...(betterAuthKvUrl ? { kvUrl: betterAuthKvUrl } : {}),
        };
        const infraEnabled = Boolean(betterAuthApiKey);
        const authPlugins = [
            jwt(),
            dash({
                ...betterAuthInfraOptions,
                activityTracking: {
                    enabled: true,
                    updateInterval: 300000,
                },
            }),
            ...(infraEnabled
                ? [
                      sentinel({
                          ...betterAuthInfraOptions,
                          security: {
                              credentialStuffing: {
                                  enabled: true,
                                  thresholds: {
                                      challenge: 3,
                                      block: 5,
                                  },
                                  windowSeconds: 3600,
                                  cooldownSeconds: 900,
                              },
                              impossibleTravel: {
                                  enabled: true,
                                  action: 'log',
                              },
                              botBlocking: {
                                  action: 'challenge',
                              },
                              suspiciousIpBlocking: {
                                  action: 'log',
                              },
                              velocity: {
                                  enabled: true,
                                  thresholds: {
                                      challenge: 10,
                                      block: 20,
                                  },
                                  maxSignupsPerVisitor: 5,
                                  maxPasswordResetsPerIp: 10,
                                  maxSignInsPerIp: 50,
                                  windowSeconds: 3600,
                                  action: 'challenge',
                              },
                              challengeDifficulty: 18,
                          },
                      }),
                  ]
                : []),
        ];

        async function findInitialOrganizationId(userId: string): Promise<string | null> {
            const [existingMembership] = await db
                .select({ organizationId: schema.organizationMembers.organizationId })
                .from(schema.organizationMembers)
                .where(eq(schema.organizationMembers.userId, userId))
                .limit(1);

            const resolvedOrganizationId = resolveOrganizationIdForSession({
                membershipOrganizationId: existingMembership?.organizationId ?? null,
            });

            if (!resolvedOrganizationId) {
                return null;
            }

            return resolvedOrganizationId;
        }

        async function hasExistingOrganization(userId: string): Promise<boolean> {
            return Boolean(await findInitialOrganizationId(userId));
        }

        async function getOrganizationMemberRole(organizationId: string, userId: string) {
            const [membership] = await db
                .select({ role: schema.organizationMembers.role })
                .from(schema.organizationMembers)
                .where(
                    and(
                        eq(schema.organizationMembers.organizationId, organizationId),
                        eq(schema.organizationMembers.userId, userId),
                        or(eq(schema.organizationMembers.status, 'active'), isNull(schema.organizationMembers.status)),
                    ),
                )
                .limit(1);

            return membership?.role ?? null;
        }

        /**
         * Shared helper: create a default organization + member relation through better-auth.
         * The plugin owns the organization/member writes.
         */
        async function ensureDefaultOrganizationForUser(auth: any, userId: string, email: string | null | undefined, name?: string | null) {
            if (isDesktop) {
                return;
            }

            const existingOrganizationId = await findInitialOrganizationId(userId);
            if (existingOrganizationId) {
                return;
            }

            if (email) {
                const db = await getDBService();
                if (await db.organizations.hasPendingInvitationForEmail(email)) return;
            }

            const defaults = buildDefaultOrganizationValues(userId, email, name);
            const created = await createProvisionedOrganization({
                auth,
                userId,
                name: defaults.name,
                slug: defaults.slug,
                provisioningKind: 'system_default',
            });

            const organizationId = created?.id ?? null;
            if (!organizationId) {
                throw new Error(`failed_to_create_default_organization_for_${userId}`);
            }

            console.log(`[auth] default organization ${organizationId} created for user ${userId}`);
        }

        const auth = betterAuth({
            appName: 'Dory',
            database: drizzleAdapter(db, { provider, schema }),
            plugins: [
                ...authPlugins,
                anonymous({
                    emailDomainName: 'anon.getdory.dev',
                    generateName: ctx => (isDesktop || isDesktopAuthRequest(ctx.headers) ? 'Local User' : 'Guest'),
                    // A local workspace stays available when switching to a Dory account.
                    disableDeleteAnonymousUser: isDesktop,
                    onLinkAccount: async ({ anonymousUser, newUser, ctx }) => {
                        if (isDesktop) return;
                        console.log('[auth][onLinkAccount] start', {
                            anonymousUserId: anonymousUser.user.id,
                            anonymousIsAnonymous: anonymousUser.user.isAnonymous,
                            anonymousActiveOrganizationId: anonymousUser.session.activeOrganizationId ?? null,
                            newUserId: newUser.user.id,
                            newUserEmail: newUser.user.email ?? null,
                            newUserIsAnonymous: newUser.user.isAnonymous,
                            newActiveOrganizationId: newUser.session.activeOrganizationId ?? null,
                        });

                        await linkAnonymousOrganizationToUser({
                            anonymousUserId: anonymousUser.user.id,
                            anonymousActiveOrganizationId: anonymousUser.session.activeOrganizationId ?? null,
                            newUserId: newUser.user.id,
                            newSessionToken: newUser.session.token,
                            newActiveOrganizationId: newUser.session.activeOrganizationId ?? null,
                        });

                        console.log('[auth][onLinkAccount] completed', {
                            anonymousUserId: anonymousUser.user.id,
                            newUserId: newUser.user.id,
                            clearedRecoveryCookie: newUser.user.id !== anonymousUser.user.id && !isAnonymousUser(newUser.user),
                        });

                        if (newUser.user.id !== anonymousUser.user.id && !isAnonymousUser(newUser.user)) {
                            appendClearAnonymousRecoveryCookieHeader(ctx.responseHeaders, ctx.request?.url);
                        }
                    },
                }),
                organization({
                    allowUserToCreateOrganization: user => !isAnonymousUser(user),
                    ac: organizationAc,
                    roles: organizationRoles,
                    dynamicAccessControl: { enabled: true },
                    creatorRole: 'owner',
                    invitationExpiresIn: 60 * 60 * 48,
                    cancelPendingInvitationsOnReInvite: true,
                    schema: {
                        session: {
                            fields: {
                                activeOrganizationId: 'activeOrganizationId',
                            },
                        },
                        organization: {
                            modelName: 'organizations',
                            fields: {
                                name: 'name',
                                slug: 'slug',
                                logo: 'logo',
                                metadata: 'metadata',
                                createdAt: 'createdAt',
                                updatedAt: 'updatedAt',
                            },
                            additionalFields: {
                                ownerUserId: {
                                    type: 'string',
                                    required: false,
                                    input: false,
                                },
                                provisioningKind: {
                                    type: 'string',
                                    required: false,
                                    input: false,
                                },
                            },
                        },
                        member: {
                            modelName: 'organizationMembers',
                            fields: {
                                organizationId: 'organizationId',
                                userId: 'userId',
                                role: 'role',
                                createdAt: 'createdAt',
                            },
                            additionalFields: {
                                status: {
                                    type: 'string',
                                    required: false,
                                    input: false,
                                },
                                joinedAt: {
                                    type: 'date',
                                    required: false,
                                    input: false,
                                },
                            },
                        },
                        invitation: {
                            modelName: 'invitation',
                            fields: {
                                organizationId: 'organizationId',
                                email: 'email',
                                role: 'role',
                                status: 'status',
                                expiresAt: 'expiresAt',
                                createdAt: 'createdAt',
                                inviterId: 'inviterId',
                            },
                        },
                    },
                    organizationHooks: {
                        beforeDeleteOrganization: async ({ organization, user }) => {
                            const db = await getDBService();
                            const removed = await db.organizations.deleteOwnedOrganization(organization.id, user.id);
                            if (!removed) throw new Error('Only the current owner can delete this team.');
                            if (!isDesktop) {
                                const { cleanUploads } = await import('./local-files/upload-cleanup');
                                await cleanUploads(db, organization.id).catch(() => console.warn('Pending organization upload cleanup'));
                            }
                        },
                        beforeCreateOrganization: async ({ organization, user }) => {
                            return {
                                data: {
                                    ...organization,
                                    ownerUserId: user.id,
                                },
                            };
                        },
                        afterCreateOrganization: async ({ organization, user }) => {
                            await ensureOrganizationDefaults(user.id, organization.id);
                        },
                    },
                    sendInvitationEmail: async ({ id, email, role, organization, inviter }) => {
                        if (!publicAuthBaseUrl) {
                            throw new Error('BETTER_AUTH_URL is required to send organization invitations');
                        }

                        const locale = await getServerLocale();
                        const t = (key: string, values?: Record<string, unknown>) => translate(locale, key, values);
                        const invitationUrl = new URL('/organization/accept-invitation', publicAuthBaseUrl);
                        invitationUrl.searchParams.set('invitationId', id);

                        await sendEmail({
                            to: email,
                            subject: `Invitation to join ${organization.name}`,
                            text: `You've been invited to join ${organization.name} as ${role}. Accept the invitation: ${invitationUrl.toString()}`,
                            html: `
                                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #0f172a; padding: 24px;">
                                    <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
                                        <img src="https://app.getdory.dev/logo.png" width="32" height="32" alt="Dory" style="display: inline-block; border-radius: 6px;" />
                                        <span style="font-size: 16px; font-weight: 600; color: #0f172a;">Dory</span>
                                    </div>
                                    <h2 style="margin: 0 0 12px; font-size: 20px;">Invitation to join ${organization.name}</h2>
                                    <p style="margin: 0 0 12px; font-size: 14px; color: #334155;">
                                        ${inviter.user.name || inviter.user.email} invited you to join <strong>${organization.name}</strong> as <strong>${role}</strong>.
                                    </p>
                                    <p style="margin: 0 0 24px;">
                                        <a href="${invitationUrl.toString()}" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 14px;">
                                            Accept invitation
                                        </a>
                                    </p>
                                    <p style="margin: 0 0 8px; font-size: 12px; color: #64748b;">
                                        If you do not have an account yet, sign up with this email address first, then accept the invitation.
                                    </p>
                                    <p style="margin: 0; font-size: 12px; color: #2563eb; word-break: break-all;">
                                        <a href="${invitationUrl.toString()}" style="color: #2563eb; text-decoration: underline;">${invitationUrl.toString()}</a>
                                    </p>
                                </div>
                            `.trim(),
                        });
                    },
                }),
                ...(stripeBillingEnabled
                    ? [
                          stripePlugin({
                              stripeClient: stripeClient!,
                              stripeWebhookSecret,
                              createCustomerOnSignUp: false,
                              organization: {
                                  enabled: true,
                                  getCustomerCreateParams: async (_organization, ctx) => ({
                                      email: ctx.context.session?.user?.email ?? undefined,
                                  }),
                              },
                              subscription: {
                                  enabled: true,
                                  plans: [
                                      {
                                          name: 'pro',
                                          priceId: stripeProMonthlyPriceId,
                                      },
                                  ],
                                  getCheckoutSessionParams: async ({ user, session, subscription }) => {
                                      if (!stripeClient || !subscription.stripeCustomerId) {
                                          return {};
                                      }

                                      const isOrganizationSubscription = session.activeOrganizationId === subscription.referenceId;
                                      const ownerEmail = user.email?.trim() || '';

                                      if (!isOrganizationSubscription || !ownerEmail) {
                                          return {};
                                      }

                                      try {
                                          const stripeCustomer = await stripeClient.customers.retrieve(subscription.stripeCustomerId);
                                          if (!stripeCustomer.deleted && stripeCustomer.email !== ownerEmail) {
                                              await stripeClient.customers.update(subscription.stripeCustomerId, {
                                                  email: ownerEmail,
                                              });
                                          }
                                      } catch (error) {
                                          console.warn('[auth] failed to sync organization Stripe customer email before checkout', {
                                              customerId: subscription.stripeCustomerId,
                                              referenceId: subscription.referenceId,
                                              error,
                                          });
                                      }

                                      return {};
                                  },
                                  authorizeReference: async ({ user, referenceId }) => {
                                      const role = await getOrganizationMemberRole(referenceId, user.id);
                                      return canManageOrganizationBilling(role);
                                  },
                              },
                              schema: {
                                  user: {
                                      fields: {
                                          stripeCustomerId: 'stripeCustomerId',
                                      },
                                  },
                                  organization: {
                                      modelName: 'organizations',
                                      fields: {
                                          stripeCustomerId: 'stripeCustomerId',
                                      },
                                  },
                                  subscription: {
                                      modelName: 'subscription',
                                      fields: {
                                          plan: 'plan',
                                          referenceId: 'referenceId',
                                          stripeCustomerId: 'stripeCustomerId',
                                          stripeSubscriptionId: 'stripeSubscriptionId',
                                          status: 'status',
                                          periodStart: 'periodStart',
                                          periodEnd: 'periodEnd',
                                          trialStart: 'trialStart',
                                          trialEnd: 'trialEnd',
                                          cancelAtPeriodEnd: 'cancelAtPeriodEnd',
                                          cancelAt: 'cancelAt',
                                          canceledAt: 'canceledAt',
                                          endedAt: 'endedAt',
                                          seats: 'seats',
                                          billingInterval: 'billingInterval',
                                          stripeScheduleId: 'stripeScheduleId',
                                          createdAt: 'createdAt',
                                          updatedAt: 'updatedAt',
                                      },
                                  },
                              },
                          }),
                      ]
                    : []),
            ],
            baseURL: isDesktop && desktopOrigin ? desktopOrigin : undefined,
            advanced: {
                ...(isDesktop ? { useSecureCookies: false } : {}),
                ipAddress: {
                    ipAddressHeaders: ['x-vercel-forwarded-for', 'x-forwarded-for'],
                },
            },
            account: {
                storeStateStrategy: 'database',
                skipStateCookieCheck: true,
            },
            trustedOrigins: [
                'http://127.0.0.1:*',
                'http://localhost:*',
                `dory://`,
                `${getDesktopProtocolSchemeForServer()}://`,
                ...(process.env.TRUSTED_ORIGINS?.split(',')
                    .map(s => s.trim())
                    .filter(Boolean) ?? []),
            ],

            session: {
                expiresIn: WEB_SESSION_TTL_SECONDS,
                updateAge: SESSION_REFRESH_AGE_SECONDS,
            },

            hooks: {
                before: createAuthMiddleware(async ctx => {
                    if (ctx.path.startsWith('/organization/')) {
                        const invitations = await guardOrganizationOperation(ctx.path, ctx.body, ctx.query, () => getSessionFromCtx(ctx));
                        if (invitations) return ctx.json(invitations);
                    }
                    if (ctx.path === '/get-session' && (isDesktop || isDesktopAuthRequest(ctx.headers))) {
                        await setShouldSkipSessionRefresh(true);
                    }
                }),
                after: createAuthMiddleware(async ctx => {
                    if (ctx.path === '/organization/get-full-organization') {
                        const org = ctx.context.returned as { id?: string; invitations?: unknown[] } | null;
                        if (org?.id && org.invitations?.length) {
                            const session = await getSessionFromCtx(ctx);
                            const { getDBService } = await import('@dory/database');
                            const access = session && await (await getDBService()).organizations.resolveAccess(org.id, session.user.id);
                            if (!access?.permissions.invitation.read) return ctx.json({ ...org, invitations: [] });
                        }
                    }
                    const desktopRequest = isDesktop || isDesktopAuthRequest(ctx.headers);
                    if (!desktopRequest) return;

                    const activeSession = ctx.context.newSession ?? (ctx.path === '/get-session' ? ctx.context.session : null);
                    if (!activeSession?.session?.token) return;

                    if (activeSession.session.expiresAt.toISOString() !== PERMANENT_SESSION_EXPIRES_AT) {
                        await ctx.context.internalAdapter.updateSession(activeSession.session.token, {
                            expiresAt: new Date(PERMANENT_SESSION_EXPIRES_AT),
                        });
                    }

                    const lifetime = resolveSessionLifetime({ desktop: true });
                    await ctx.setSignedCookie(ctx.context.authCookies.sessionToken.name, activeSession.session.token, ctx.context.secret, {
                        ...ctx.context.authCookies.sessionToken.attributes,
                        maxAge: lifetime.cookieMaxAgeSeconds,
                    });
                }),
            },

            /**
             * ✅ Database hooks:
             * user.create.after: runs after any new-user creation (email / social / magic link, etc.)
             *
             * Used to:
             *   - auto-create a organization on first social login
             *   - for email signup, optionally wait for emailVerified=true (enabled here)
             */
            databaseHooks: {
                user: {
                    create: {
                        after: async rawUser => {
                            const user = rawUser as AuthUser;

                            if (isAnonymousUser(user)) {
                                return;
                            }

                            // Skip if the user is already attached to an organization.
                            const existingOrganizationId = await findInitialOrganizationId(user.id);

                            // For social login:
                            //   - If SSO marks email as verified, emailVerified is true
                            //   → Create the organization immediately here
                            //
                            // For email+password signup:
                            //   - With requireEmailVerification, emailVerified is usually false
                            //   → Create the organization in afterEmailVerification instead
                            //   - Without email verification, create immediately so the first session has an active organization.
                            if (
                                shouldCreateDefaultOrganization({
                                    isDesktop,
                                    existingOrganizationId,
                                    emailVerified: user.emailVerified,
                                    requireEmailVerification: REQUIRE_EMAIL_VERIFICATION,
                                })
                            ) {
                                await ensureDefaultOrganizationForUser(auth as any, user.id, user.email, user.name);
                            }
                        },
                    },
                },
                session: {
                    create: {
                        before: async (rawSession, context) => {
                            const session = rawSession as SessionWithActiveOrganization;
                            const desktopSession = isDesktop || isDesktopAuthRequest(context?.headers);
                            const activeOrganizationId = resolveOrganizationIdForSession({
                                activeOrganizationId: session.activeOrganizationId ?? null,
                                membershipOrganizationId: await findInitialOrganizationId(session.userId),
                            });

                            return {
                                data: {
                                    ...session,
                                    activeOrganizationId,
                                    ...(desktopSession
                                        ? {
                                              expiresAt: resolveSessionLifetime({
                                                  desktop: true,
                                              }).expiresAt,
                                          }
                                        : {}),
                                },
                            };
                        },
                    },
                },
            },

            emailAndPassword: {
                enabled: true,
                requireEmailVerification: REQUIRE_EMAIL_VERIFICATION,
                autoSignInAfterVerification: true,

                sendResetPassword: async ({ user, url }) => {
                    const locale = await getServerLocale();
                    const t = (key: string, values?: Record<string, unknown>) => translate(locale, key, values);
                    await sendEmail({
                        to: user.email,
                        subject: t('Auth.Emails.ResetPassword.Subject'),
                        text: t('Auth.Emails.ResetPassword.Text', { url }),
                        html: `
                            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #0f172a; padding: 24px;">
                                <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
                                    <img src="https://app.getdory.dev/logo.png" width="32" height="32" alt="${t('Auth.Emails.ResetPassword.BrandName')}" style="display: inline-block; border-radius: 6px;" />
                                    <span style="font-size: 16px; font-weight: 600; color: #0f172a;">${t('Auth.Emails.ResetPassword.BrandName')}</span>
                                </div>
                                <h2 style="margin: 0 0 12px; font-size: 20px;">${t('Auth.Emails.ResetPassword.Subject')}</h2>
                                <p style="margin: 0 0 16px; font-size: 14px; color: #334155;">
                                    ${t('Auth.Emails.ResetPassword.Intro')}
                                </p>
                                <p style="margin: 0 0 24px;">
                                    <a href="${url}" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 14px;">
                                        ${t('Auth.Emails.ResetPassword.Button')}
                                    </a>
                                </p>
                                <p style="margin: 0 0 8px; font-size: 12px; color: #64748b;">
                                    ${t('Auth.Emails.ResetPassword.Fallback')}
                                </p>
                                <p style="margin: 0; font-size: 12px; color: #2563eb; word-break: break-all;">
                                    <a href="${url}" style="color: #2563eb; text-decoration: underline;">${url}</a>
                                </p>
                            </div>
                        `.trim(),
                    });
                },
            },

            emailVerification: {
                sendOnSignUp: REQUIRE_EMAIL_VERIFICATION,

                sendVerificationEmail: async ({ user, url }) => {
                    const locale = await getServerLocale();
                    const t = (key: string, values?: Record<string, unknown>) => translate(locale, key, values);
                    const deliveryUrl = withElectronEmailVerificationState(url, {
                        id: user.id,
                        email: user.email,
                    });
                    await sendEmail({
                        to: user.email,
                        subject: t('Auth.Emails.VerifyEmail.Subject'),
                        text: t('Auth.Emails.VerifyEmail.Text', { url: deliveryUrl }),
                        html: `
                            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #0f172a; padding: 24px;">
                                <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
                                    <img src="https://app.getdory.dev/logo.png" width="32" height="32" alt="${t('Auth.Emails.VerifyEmail.BrandName')}" style="display: inline-block; border-radius: 6px;" />
                                    <span style="font-size: 16px; font-weight: 600; color: #0f172a;">${t('Auth.Emails.VerifyEmail.BrandName')}</span>
                                </div>
                                <h2 style="margin: 0 0 12px; font-size: 20px;">${t('Auth.Emails.VerifyEmail.Subject')}</h2>
                                <p style="margin: 0 0 16px; font-size: 14px; color: #334155;">
                                    ${t('Auth.Emails.VerifyEmail.Intro')}
                                </p>
                                <p style="margin: 0 0 24px;">
                                    <a href="${deliveryUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 10px 18px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 14px;">
                                        ${t('Auth.Emails.VerifyEmail.Button')}
                                    </a>
                                </p>
                                <p style="margin: 0 0 8px; font-size: 12px; color: #64748b;">
                                    ${t('Auth.Emails.VerifyEmail.Fallback')}
                                </p>
                                <p style="margin: 0; font-size: 12px; color: #2563eb; word-break: break-all;">
                                    <a href="${deliveryUrl}" target="_blank" rel="noopener noreferrer" style="color: #2563eb; text-decoration: underline;">${deliveryUrl}</a>
                                </p>
                            </div>
                        `.trim(),
                    });
                },

                /**
                 * ✅ After email verification:
                 * - Create organization only if the user has not joined any organization yet
                 * - Covers two cases:
                 *   1) Standard email+password signup
                 *   2) Social login where SSO doesn't mark emailVerified
                 */
                afterEmailVerification: async (rawUser, request) => {
                    const user = rawUser as AuthUser;

                    if (await hasExistingOrganization(user.id)) {
                        // Possibly created via databaseHooks during social login,
                        // or backfilled from an existing membership.
                        return;
                    }

                    if (request?.headers) {
                        const anonymousSession = await auth.api
                            .getSession({
                                headers: request.headers,
                            })
                            .catch(() => null);
                        if (isAnonymousUser(anonymousSession?.user)) {
                            return;
                        }
                    }

                    await ensureDefaultOrganizationForUser(auth as any, user.id, user.email, user.name);
                },
            },

            socialProviders: {
                ...(process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim()
                    ? { github: { clientId: process.env.GITHUB_CLIENT_ID.trim(), clientSecret: process.env.GITHUB_CLIENT_SECRET.trim() } }
                    : {}),
                ...(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
                    ? { google: { clientId: process.env.GOOGLE_CLIENT_ID.trim(), clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim() } }
                    : {}),
            },
        });

        await ensureConfiguredInitUser(auth as any);

        return auth;
    })();
}

const getCachedAuth = createCachedAsyncFactory(createAuth);

export async function getAuth() {
    return getCachedAuth();
}
