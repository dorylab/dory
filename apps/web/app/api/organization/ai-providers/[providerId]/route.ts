import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { retrievalConfigsSchema, validRetrievalModels } from '@/lib/server/ai/retrieval';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { isGlobalAiProviderConfiguredFromEnv, isOrganizationAiProviderConfigured } from '@dory/ee/ai/organization-ai-providers';
import { isAiProviderApiKeyRequired, isAiProviderAvailable, isAiProviderBaseUrlRequired, isAiProviderModelAllowed, isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { buildOrganizationAiProvidersPayloadForRequest, resolveGlobalAiProviderForRequest } from '@/lib/server/organization-ai-providers/cloud-system-provider';
import { resolveOrganizationAiProviderEntitlementForRequest } from '@/lib/server/organization-ai-providers/entitlement';
import { assertLocalAiAgentAvailable } from '@/lib/server/local-ai/detection';
import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import { ORGANIZATION_AI_PROVIDERS } from '@dory/database/postgres/impl/organization-ai-providers';

export const runtime = 'nodejs';

const patchSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('set_default'),
    }),
    z.object({
        action: z.literal('set_enabled'),
        enabled: z.boolean(),
    }),
    z.object({
        action: z.literal('update'),
        provider: z.enum(ORGANIZATION_AI_PROVIDERS).default('openai'),
        model: z.string().trim().max(120),
        retrievalModels: retrievalConfigsSchema.optional(),
        baseUrl: z.string().trim().max(500).optional().nullable(),
        apiKey: z.string().trim().max(2000).optional().nullable(),
    }),
]);

type RouteContext = {
    params: Promise<{ providerId: string }>;
};

export function PATCH(req: NextRequest, context: RouteContext) {
    return withOrganizationPermission('aiSettings.manage', async ({ db, organizationId, userId }) => {
        const locale = await getApiLocale();
        const { providerId } = await context.params;
        const parsed = patchSchema.safeParse(await req.json().catch(() => ({})));

        if (!parsed.success) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.VALIDATION_ERROR,
                    message: parsed.error.issues[0]?.message ?? translateApi('Api.Errors.InvalidParams', undefined, locale),
                }),
                { status: 400 },
            );
        }

        const entitlement = await resolveOrganizationAiProviderEntitlementForRequest(db, organizationId);
        const organizationProviderUnavailableResponse = () =>
            NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.FORBIDDEN,
                    message: translateApi('Api.OrganizationAiProviders.OrganizationProviderUnavailableInOss', undefined, locale),
                }),
                { status: 403 },
            );

        let globalProvider: Awaited<ReturnType<typeof resolveGlobalAiProviderForRequest>> | undefined;
        if (providerId === 'system') {
            if (parsed.data.action !== 'set_default') {
                return NextResponse.json(
                    ResponseUtil.error({
                        code: ErrorCodes.VALIDATION_ERROR,
                        message: translateApi('Api.OrganizationAiProviders.SystemProviderReadOnly', undefined, locale),
                    }),
                    { status: 400 },
                );
            }

            globalProvider = await resolveGlobalAiProviderForRequest();
            const systemProviderConfigured = globalProvider?.configured ?? isGlobalAiProviderConfiguredFromEnv();
            if (!systemProviderConfigured) {
                return NextResponse.json(
                    ResponseUtil.error({
                        code: ErrorCodes.VALIDATION_ERROR,
                        message: translateApi('Api.OrganizationAiProviders.SystemProviderUnavailable', undefined, locale),
                    }),
                    { status: 400 },
                );
            }

            await db.organizationAiProviders.clearDefault(organizationId);
        } else {
            const provider = await db.organizationAiProviders.get(organizationId, providerId);
            if (!provider) {
                return NextResponse.json(
                    ResponseUtil.error({
                        code: ErrorCodes.NOT_FOUND,
                        message: translateApi('Api.OrganizationAiProviders.ProviderNotFound', undefined, locale),
                    }),
                    { status: 404 },
                );
            }

            if (parsed.data.action === 'set_default') {
                if (!entitlement.capability.enabled && !isLocalAiAgentProvider(provider.provider)) {
                    return organizationProviderUnavailableResponse();
                }

                if (!isOrganizationAiProviderConfigured(provider)) {
                    return NextResponse.json(
                        ResponseUtil.error({
                            code: ErrorCodes.VALIDATION_ERROR,
                            message: translateApi('Api.OrganizationAiProviders.ProviderIncomplete', undefined, locale),
                        }),
                        { status: 400 },
                    );
                }

                if (isLocalAiAgentProvider(provider.provider)) {
                    try {
                        await assertLocalAiAgentAvailable(provider.provider, {
                            db,
                            organizationId,
                            target: provider.baseUrl,
                        });
                    } catch (error) {
                        return NextResponse.json(
                            ResponseUtil.error({
                                code: ErrorCodes.VALIDATION_ERROR,
                                message: error instanceof Error ? error.message : translateApi('Api.OrganizationAiProviders.LocalAgentUnavailable', undefined, locale),
                            }),
                            { status: 400 },
                        );
                    }
                }

                await db.organizationAiProviders.update({
                    organizationId,
                    id: providerId,
                    isDefault: true,
                    enabled: true,
                    updatedByUserId: userId,
                });
            }

            if (parsed.data.action === 'set_enabled') {
                if (!entitlement.capability.enabled && !isLocalAiAgentProvider(provider.provider)) {
                    return organizationProviderUnavailableResponse();
                }

                await db.organizationAiProviders.update({
                    organizationId,
                    id: providerId,
                    enabled: parsed.data.enabled,
                    updatedByUserId: userId,
                });
            }

            if (parsed.data.action === 'update') {
                if (!entitlement.capability.enabled && !isLocalAiAgentProvider(parsed.data.provider)) {
                    return organizationProviderUnavailableResponse();
                }

                if (!isAiProviderAvailable(parsed.data.provider)) {
                    return NextResponse.json(
                        ResponseUtil.error({
                            code: ErrorCodes.VALIDATION_ERROR,
                            message: translateApi('Api.OrganizationAiProviders.UnsupportedProvider', undefined, locale),
                        }),
                        { status: 400 },
                    );
                }

                const baseUrl = parsed.data.baseUrl === undefined ? provider.baseUrl : parsed.data.baseUrl;
                const hasModel = parsed.data.model ? isAiProviderModelAllowed(parsed.data.provider, parsed.data.model, provider) : Boolean(parsed.data.retrievalModels?.length);
                if (!hasModel || !validRetrievalModels({ provider: parsed.data.provider, baseUrl }, parsed.data.retrievalModels)) {
                    return NextResponse.json(
                        ResponseUtil.error({
                            code: ErrorCodes.VALIDATION_ERROR,
                            message: translateApi('Api.OrganizationAiProviders.UnsupportedModel', undefined, locale),
                        }),
                        { status: 400 },
                    );
                }

                const sameEndpoint = provider.provider === parsed.data.provider && provider.baseUrl === (baseUrl || null);
                const keepsExistingKey = sameEndpoint && !parsed.data.apiKey && provider.hasKey;
                const nextHasKey = Boolean(parsed.data.apiKey) || keepsExistingKey;
                if (isAiProviderBaseUrlRequired(parsed.data.provider) && !baseUrl) {
                    return NextResponse.json(
                        ResponseUtil.error({
                            code: ErrorCodes.VALIDATION_ERROR,
                            message: translateApi('Api.OrganizationAiProviders.BaseUrlRequired', undefined, locale),
                        }),
                        { status: 400 },
                    );
                }

                if (isAiProviderApiKeyRequired(parsed.data.provider) && !nextHasKey) {
                    return NextResponse.json(
                        ResponseUtil.error({
                            code: ErrorCodes.VALIDATION_ERROR,
                            message: translateApi('Api.OrganizationAiProviders.ApiKeyRequired', undefined, locale),
                        }),
                        { status: 400 },
                    );
                }

                if (isLocalAiAgentProvider(parsed.data.provider)) {
                    try {
                        await assertLocalAiAgentAvailable(parsed.data.provider, {
                            db,
                            organizationId,
                            target: baseUrl,
                        });
                    } catch (error) {
                        return NextResponse.json(
                            ResponseUtil.error({
                                code: ErrorCodes.VALIDATION_ERROR,
                                message: error instanceof Error ? error.message : translateApi('Api.OrganizationAiProviders.LocalAgentUnavailable', undefined, locale),
                            }),
                            { status: 400 },
                        );
                    }
                }

                await db.organizationAiProviders.update({
                    organizationId,
                    id: providerId,
                    updatedByUserId: userId,
                    provider: parsed.data.provider,
                    model: parsed.data.model,
                    retrievalModels: parsed.data.retrievalModels,
                    baseUrl,
                    apiKey: keepsExistingKey ? undefined : parsed.data.apiKey || null,
                });
            }
        }

        return NextResponse.json(
            ResponseUtil.success(
                await buildOrganizationAiProvidersPayloadForRequest({
                    db,
                    organizationId,
                    canManage: true,
                    entitlementMode: entitlement.entitlementMode,
                    billingPlan: entitlement.billingPlan,
                    globalProvider,
                }),
            ),
        );
    })(req);
}

export function DELETE(req: NextRequest, context: RouteContext) {
    return withOrganizationPermission('aiSettings.manage', async ({ db, organizationId }) => {
        const locale = await getApiLocale();
        const { providerId } = await context.params;
        const entitlement = await resolveOrganizationAiProviderEntitlementForRequest(db, organizationId);

        if (providerId === 'system') {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.VALIDATION_ERROR,
                    message: translateApi('Api.OrganizationAiProviders.SystemProviderReadOnly', undefined, locale),
                }),
                { status: 400 },
            );
        }

        const provider = await db.organizationAiProviders.get(organizationId, providerId);
        if (!provider) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.NOT_FOUND,
                    message: translateApi('Api.OrganizationAiProviders.ProviderNotFound', undefined, locale),
                }),
                { status: 404 },
            );
        }

        if (!entitlement.capability.enabled && !isLocalAiAgentProvider(provider.provider)) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.FORBIDDEN,
                    message: translateApi('Api.OrganizationAiProviders.OrganizationProviderUnavailableInOss', undefined, locale),
                }),
                { status: 403 },
            );
        }

        const deleted = await db.organizationAiProviders.delete(organizationId, providerId);
        if (!deleted) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.NOT_FOUND,
                    message: translateApi('Api.OrganizationAiProviders.ProviderNotFound', undefined, locale),
                }),
                { status: 404 },
            );
        }

        return NextResponse.json(
            ResponseUtil.success(
                await buildOrganizationAiProvidersPayloadForRequest({
                    db,
                    organizationId,
                    canManage: true,
                    entitlementMode: entitlement.entitlementMode,
                    billingPlan: entitlement.billingPlan,
                }),
            ),
        );
    })(req);
}
