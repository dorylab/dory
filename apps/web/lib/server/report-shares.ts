import { requireWorkReportStage, workReportStageEnabled } from '@/lib/server/work-report-rollout';
import { createHash, randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getDBService, type DBService } from '@dory/database';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { routing } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { grantActions, roleActions, type GrantAction, type ReportGrantConfig } from '@dory/shared/types/report-grant';
import { encrypt } from '@dory/shared/utils/crypto';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { EncryptJWT, importSPKI, jwtDecrypt, jwtVerify } from 'jose';
import { z } from 'zod';

import { renderReportPublication, type ReaderControls, type ReaderSelection } from '@/lib/work-documents/report-publication';
import { escapeHtml, workPrintStyles } from '@/lib/work-documents/render';
import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';

import { resolveOrganizationAccess, type OrganizationAccess } from './authz';
import { canPublish, checkPublisher, effectiveActions, grantView, grantPath, readerActions, requireGrant, shareDenied } from './share-delivery';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export const embedOrigin = z
    .string()
    .trim()
    .max(512)
    .transform(value => {
        const url = URL.parse(value);
        const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (
            !url ||
            (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
            (!local && !/^[a-z0-9][a-z0-9.-]*$/i.test(url.hostname)) ||
            url.username ||
            url.password ||
            url.pathname !== '/' ||
            url.search ||
            url.hash
        )
            throw new DatabaseError('Enter one HTTPS site origin.', 400);
        return url.origin;
    });
const rights = {
    role: z.enum(['viewer', 'editor', 'manager']).default('viewer'),
    actions: z.array(z.enum(grantActions)).max(grantActions.length).optional(),
};
const values = z.array(z.string().min(1).max(150)).min(1).max(100);
const fields = {
    ...rights,
    follow: z.boolean().default(false),
    allowFilter: z.boolean().optional(),
    simulationId: z.string().min(1).max(256).optional(),
    scenario: z.array(z.number().finite()).min(1).max(8).optional(),
    scope: z
        .object({ column: z.string().min(1).max(128), values })
        .strict()
        .optional(),
    title: z.string().trim().min(1).max(160),
    revision: z.number().int().positive(),
    locale: z.enum(routing.locales),
    layout: z.enum(['document', 'dashboard', 'slides']),
    itemIds: z.array(z.string().min(1).max(256)).min(1).max(50),
    days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
};
const request = z.discriminatedUnion('kind', [
    z.object({ ...fields, kind: z.literal('member'), email: z.string().trim().email().max(254) }).strict(),
    z.object({ ...fields, kind: z.literal('organization') }).strict(),
    z
        .object({
            ...fields,
            kind: z.literal('link'),
            password: z
                .string()
                .min(8)
                .max(128)
                .refine(value => value.trim().length >= 8)
                .optional(),
        })
        .strict(),
    z
        .object({
            ...fields,
            kind: z.literal('embed'),
            origin: embedOrigin,
            viewers: z
                .array(z.object({ subject: z.string().trim().min(1).max(256), values }).strict())
                .min(1)
                .max(100)
                .optional(),
            portalPublicKey: z.string().trim().min(64).max(4096).optional(),
        })
        .strict(),
]);

function defaultRights(kind: string, role: keyof typeof roleActions, access: OrganizationAccess) {
    return kind === 'link' || kind === 'embed' ? [] : effectiveActions(access, roleActions[role]);
}

function validateRights(kind: string, access: OrganizationAccess, actions: GrantAction[]) {
    const allowed = effectiveActions(access, actions);
    if (
        allowed.length !== actions.length ||
        (isDesktopRuntime() && actions.includes('external')) ||
        new Set(actions).size !== actions.length ||
        ((kind === 'link' || kind === 'embed') && actions.some(action => action !== 'download' && !(kind === 'link' && action === 'subscribe')))
    )
        throw shareDenied();
    return allowed;
}

export async function publishReport(db: DBService, access: OrganizationAccess, documentId: string, raw: unknown) {
    requireWorkReportStage('P4');
    const input = request.parse(raw);
    if (!canPublish(access, input.kind)) throw new DatabaseError('Publishing access required.', 403);
    if (input.allowFilter || input.simulationId || input.scenario || input.layout === 'slides') requireWorkReportStage('P3');
    const { organizationId, userId } = access;
    const { revision, title, layout, kind } = input;
    if (isDesktopRuntime() && (kind === 'link' || kind === 'embed')) throw new DatabaseError('Use a reachable web deployment to publish outside this device.', 403);
    const actions = validateRights(kind, access, input.actions ?? defaultRights(kind, input.role, access));
    const grantConfig: ReportGrantConfig = {
        role: input.role,
        actions,
        follow: input.follow,
        itemIds: input.itemIds,
        scope: input.scope,
        locale: input.locale,
        allowFilter: input.allowFilter,
        simulationId: input.simulationId,
        scenario: input.scenario,
    };
    const target = { organizationId, userId, documentId, revision };
    const saved = await db.workDocuments.getVersion(target);
    if (saved.archivedAt || saved.status !== 'ready' || saved.content.diagnostics?.length || saved.content.evidenceGroups?.some(group => group.needsReview))
        throw new DatabaseError('Only completed report versions can be shared.', 409);
    const member = input.kind === 'member' ? await db.reportShares.member(organizationId, input.email) : null;
    if (kind === 'member') {
        const recipient = member && (await resolveOrganizationAccess(organizationId, member.userId));
        if (!recipient?.isMember || !recipient.permissions.report?.read) throw new DatabaseError('Recipient unavailable.', 403);
    }
    if (input.kind === 'embed' && (input.viewers || input.portalPublicKey)) {
        if (
            !input.scope ||
            !input.viewers ||
            !input.portalPublicKey ||
            new Set(input.viewers.map(viewer => viewer.subject)).size !== input.viewers.length ||
            input.viewers.some(viewer => viewer.values.some(value => !input.scope?.values.includes(value)))
        )
            throw shareDenied();
        await importSPKI(input.portalPublicKey, 'RS256').catch(() => {
            throw new DatabaseError('Enter a valid portal public key.', 400);
        });
        grantConfig.viewers = input.viewers;
        grantConfig.portalPublicKey = input.portalPublicKey;
    }
    let html: string;
    try {
        html = renderReportPublication(saved.content, { ...input, version: saved.version });
        for (const viewer of grantConfig.viewers ?? [])
            renderReportPublication(saved.content, { ...input, version: saved.version, scope: { column: input.scope!.column, values: viewer.values } });
    } catch {
        throw new DatabaseError('Select visible metrics or charts from this version.', 400);
    }
    if (Buffer.byteLength(html) > 2_000_000) throw new DatabaseError('Select fewer components.', 413);
    const token = randomBytes(32).toString('base64url');
    const share = await db.reportShares.create({
        ...target,
        title,
        layout,
        kind,
        html: grantConfig.viewers ? '' : html,
        grantConfig,
        encryptedToken: await encrypt(token),
        version: saved.version,
        memberId: member?.id ?? null,
        origin: input.kind === 'embed' ? input.origin : null,
        expiresAt: new Date(Date.now() + input.days * 86_400_000),
        tokenHash: digest(token),
        passwordHash: input.kind === 'link' && input.password ? await hashPassword(input.password) : null,
    });
    return { share, path: '/report-share/' + token };
}

export function manageReportShares(req: NextRequest, documentId: string) {
    if (req.method !== 'GET' && req.headers.get('content-type')?.split(';')[0].toLowerCase() !== 'application/json')
        return Response.json({ error: 'Expected JSON.' }, { status: 415 });
    return withOrganizationMember(async ({ db, access }) => {
        try {
            if (!access || (!access.permissions.report?.read && req.method !== 'DELETE')) throw new DatabaseError('Report unavailable.', 403);
            const target = { documentId, organizationId: access.organizationId, userId: access.userId };
            if (req.method === 'POST') {
                const created = await publishReport(db, access, documentId, await req.json());
                return Response.json(created, { status: 201, headers: { 'Cache-Control': 'private, no-store' } });
            }
            if (req.method === 'PATCH') {
                const input = z
                    .discriminatedUnion('action', [
                        z
                            .object({ action: z.enum(['copy', 'rotate', 'rights', 'events']), shareId: z.string().uuid(), grantRevision: z.number().int().positive(), ...rights })
                            .strict(),
                        z.object({ action: z.literal('preview'), email: z.string().trim().email().max(254), ...rights }).strict(),
                    ])
                    .parse(await req.json());
                if (input.action !== 'events') requireWorkReportStage('P4');
                if (input.action === 'preview') {
                    if (!canPublish(access, 'member')) throw shareDenied();
                    await db.workDocuments.get(target);
                    const member = await db.reportShares.member(access.organizationId, input.email);
                    const recipient = member && (await resolveOrganizationAccess(access.organizationId, member.userId));
                    if (!recipient?.isMember || !recipient.permissions.report.read || recipient.userId !== member?.userId || recipient.organizationId !== access.organizationId)
                        throw shareDenied();
                    const actions = validateRights('member', access, input.actions ?? defaultRights('member', input.role, access));
                    return Response.json({ actions: effectiveActions(recipient, actions) }, { headers: { 'Cache-Control': 'private, no-store' } });
                }
                const grant = await requireGrant(db, access.organizationId, input.shareId);
                if (grant.sourceKind !== 'document' || grant.userId !== access.userId || grant.documentId !== documentId || grant.grantRevision !== input.grantRevision)
                    throw shareDenied();
                const details = { ...target, shareId: grant.id, grantRevision: input.grantRevision };
                const reply = (result: unknown) => Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
                if (input.action === 'events') return reply({ events: await db.reportShares.events(grant.id) });
                if (input.action === 'copy') return reply({ share: { id: grant.id, kind: grant.kind, dynamic: grant.dynamic }, path: await grantPath(grant) });
                if (input.action === 'rights') {
                    const actions = validateRights(grant.kind, access, input.actions ?? defaultRights(grant.kind, input.role, access));
                    if (grant.grantConfig.parentId && actions.some(a => !grant.grantConfig.actions?.includes(a))) throw shareDenied();
                    await db.reportShares.updateGrant(details, { grantConfig: { ...grant.grantConfig, role: input.role, actions } });
                    await db.reportShares.recordEvent({ shareId: grant.id, actorId: access.userId, operation: 'rights' });
                    return reply({ ok: true });
                }
                const token = randomBytes(32).toString('base64url');
                const share = await db.reportShares.updateGrant(details, { tokenHash: digest(token), encryptedToken: await encrypt(token) });
                await db.reportShares.recordEvent({ shareId: grant.id, actorId: access.userId, operation: 'rotate' });
                return reply({ share, path: '/report-share/' + token });
            }
            if (req.method === 'DELETE') {
                const { shareId } = z
                    .object({ shareId: z.string().uuid() })
                    .strict()
                    .parse(await req.json());
                await db.reportShares.revoke({ ...target, shareId });
                return new Response(null, { status: 204 });
            }
            await db.workDocuments.get(target);
            const shares = await Promise.all(
                (await db.reportShares.list(target)).map(async item => {
                    try {
                        const grant = await requireGrant(db, access.organizationId, item.id);
                        return { ...item, actions: grant.grantConfig.actions };
                    } catch (error) {
                        if (!(error instanceof DatabaseError && [403, 404, 410].includes(error.code))) throw error;
                        return { ...item, restricted: true, actions: [], email: null, origin: null };
                    }
                }),
            );
            return Response.json({ shares }, { headers: { 'Cache-Control': 'private, no-store' } });
        } catch (error) {
            if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: 'Invalid publication request.' }, { status: 400 });
            if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
            return Response.json({ error: 'Publication unavailable.' }, { status: 500 });
        }
    })(req);
}

const readHeaders = {
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
};

function challenge(req: Request, status = 200) {
    const locale = normalizeLocale(req.headers.get('accept-language')?.split(/[-,;]/)[0]);
    const label = (key: string) => escapeHtml(translate(locale, 'ReportPublish.' + key));
    const warning = status === 429 ? label('limited') : status === 403 ? label('incorrect') : '';
    const page = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${label('locked')}</title><style>${workPrintStyles}form{max-width:26rem;margin:10vh auto}input,button{font:inherit;padding:.45rem .75rem;max-width:100%;box-sizing:border-box}</style></head><body><form method="post"><h1>${label('locked')}</h1><p role="alert">${warning}</p><input type="password" aria-label="${label('password')}" name="password" placeholder="${label('password')}" autocomplete="off" required maxlength="128"><button type="submit">${label('unlock')}</button></form></body></html>`;
    return new Response(page, {
        status,
        headers: {
            ...readHeaders,
            ...(status === 429 ? { 'Retry-After': '60' } : {}),
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        },
    });
}

// The iframe carries only a short-lived, authenticated continuation, never the portal assertion or a password.
// On each interaction the grant, version, identity mapping and actions are read again.
const continuation = z
    .object({
        aud: z.string(),
        exp: z.number().int(),
        revision: z.number().int(),
        subject: z.string().optional(),
        reader: z.string().optional(),
    })
    .strict();

// Each link has an independently randomized server-only ciphertext. Rotation also invalidates open forms.
function formKey(encryptedToken: string | null) {
    if (!encryptedToken) throw shareDenied();
    return createHash('sha256').update('report-reader-form:').update(encryptedToken).digest();
}

function publicControls(controls: ReaderControls | undefined, locale: NonNullable<ReportGrantConfig['locale']>, state: string, download: boolean) {
    const t = (key: string) => escapeHtml(translate(locale, 'ReportGrant.' + key));
    const choices = controls?.choices ?? [];
    const inputs = controls?.inputs ?? [];
    const filter = choices.length
        ? `<label>${t('filter')} <select name="narrow"><option value="">${t('all')}</option>${choices.map(value => `<option value="${escapeHtml(value)}" ${controls?.narrow === value ? 'selected' : ''}>${escapeHtml(value)}</option>`).join('')}</select></label>`
        : '';
    const fields = inputs
        .map(input => {
            const field =
                input.control === 'select'
                    ? `<select name="value">${input.options?.map(value => `<option ${value === input.value ? 'selected' : ''}>${value}</option>`).join('')}</select>`
                    : `<input required name="value" type="number" min="${input.minimum}" max="${input.maximum}" step="${input.step}" value="${input.value}">`;
            return `<label>${escapeHtml(input.label)} ${field} ${escapeHtml(input.unit ?? '')}</label>`;
        })
        .join('');
    const actions =
        filter || fields ? `<button name="action" value="apply">${t('calculate')}</button><button name="action" value="reset" formnovalidate>${t('reset')}</button>` : '';
    const attachment = download ? `<button name="action" value="download" formnovalidate>${t('download')}</button>` : '';
    return `<form method="post" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:1em"><input type="hidden" name="state" value="${escapeHtml(state)}">${filter}${fields}${actions}${attachment}</form>`;
}

function readSelection(form: FormData): ReaderSelection {
    const narrow = z
        .string()
        .max(150)
        .parse(form.get('narrow') ?? '');
    const values = z
        .array(
            z
                .string()
                .trim()
                .min(1)
                .max(64)
                .transform(value => Number(value))
                .pipe(z.number().finite()),
        )
        .max(8)
        .parse(form.getAll('value'));
    return { narrow: narrow || undefined, values: values.length ? values : undefined };
}

export async function readReportShare(req: Request, token: string, identifyReader: () => Promise<string | undefined>) {
    const { headers } = req;
    const denied = () => new Response(null, { status: 404, headers: readHeaders });
    if (!workReportStageEnabled('P4')) return denied();
    if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return denied();
    const db = await getDBService();
    const tokenHash = digest(token);
    const stored = await db.reportShares.resolve(tokenHash);
    if (!stored) return denied();
    let reader: string | undefined;
    let scope;
    let subject: string | undefined;
    let until = Math.min(stored.expiresAt.getTime(), Date.now() + 15 * 60000);
    try {
        const grant = await checkPublisher(db, stored);
        const cfg = grant.grantConfig;
        let actions = cfg.actions ?? [];
        let form: FormData | undefined;
        if (req.method === 'POST') {
            const length = Number(headers.get('content-length'));
            if (!(length > 0 && length <= 8192) || headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return denied();
            form = await req.formData();
        }
        const state = form?.get('state');
        if (
            form &&
            (['state', 'assertion', 'password'].filter(key => form.has(key)).length > 1 ||
                ['state', 'assertion', 'password', 'action', 'narrow'].some(key => form.getAll(key).length > 1))
        )
            return denied();
        const prior =
            typeof state === 'string'
                ? continuation.parse(
                      (
                          await jwtDecrypt(state, formKey(grant.encryptedToken), {
                              audience: grant.id,
                              keyManagementAlgorithms: ['dir'],
                              contentEncryptionAlgorithms: ['A256GCM'],
                              requiredClaims: ['exp', 'aud'],
                          })
                      ).payload,
                  )
                : null;
        if (prior) {
            if (prior.revision !== grant.grantRevision) return denied();
            until = Math.min(until, prior.exp * 1000);
            subject = prior.subject;
        } else if (form && !grant.passwordHash && !cfg.viewers) return denied();
        const action = prior ? z.enum(['apply', 'reset', 'download']).parse(form?.get('action') ?? 'apply') : undefined;
        const download = action === 'download' || new URL(req.url).searchParams.has('download');
        if (grant.kind === 'member' || grant.kind === 'organization') {
            reader = await identifyReader();
            if (!reader && grant.sourceKind !== 'document' && req.method === 'GET' && !download) {
                return new Response(null, { status: 303, headers: { ...readHeaders, Location: '/sign-in?callbackURL=' + encodeURIComponent('/report-share/' + token) } });
            }
            if (!reader || (prior && reader !== prior.reader)) return denied();
            actions = await readerActions(grant, reader);
        }
        if (download && !actions.includes('download')) return denied();
        if (grant.kind === 'embed') {
            if (
                !grant.origin ||
                headers.get('sec-fetch-dest') !== 'iframe' ||
                ((!prior || headers.has('referer')) && URL.parse(headers.get('referer') ?? '')?.origin !== grant.origin)
            )
                return denied();
            const { viewers, portalPublicKey, scope: allowed } = cfg;
            if (viewers) {
                if (!allowed || !portalPublicKey || !form) return denied();
                if (!prior) {
                    const assertion = form.get('assertion');
                    if (typeof assertion !== 'string') return denied();
                    const { payload } = await jwtVerify(assertion, await importSPKI(portalPublicKey, 'RS256'), {
                        algorithms: ['RS256'],
                        issuer: grant.origin,
                        audience: grant.id,
                        requiredClaims: ['sub', 'iat', 'exp'],
                        maxTokenAge: '5m',
                    });
                    if (!payload.exp || !payload.iat || payload.exp - payload.iat > 300) return denied();
                    until = Math.min(until, payload.exp * 1000);
                    subject = payload.sub;
                }
                const viewer = viewers.find(viewer => viewer.subject === subject);
                if (!viewer) return denied();
                scope = { column: allowed.column, values: viewer.values.filter(value => allowed.values.includes(value)) };
                if (!scope.values.length) return denied();
            }
        }
        if (grant.passwordHash && !prior) {
            if (!form) return challenge(req);
            const password = form.get('password');
            if (typeof password !== 'string' || !password || password.length > 128) return challenge(req, 403);
            if (!(await db.reportShares.claimPasswordCheck(tokenHash))) return challenge(req, 429);
            if (!(await verifyPassword({ password, hash: grant.passwordHash }))) return challenge(req, 403);
        }
        if (action === 'apply' && !workReportStageEnabled('P3')) return denied();
        const selection = !download && action === 'apply' && form ? readSelection(form) : undefined;
        const view = await grantView(db, grant, { verifiedPassword: Boolean(grant.passwordHash), scope, selection });
        if (until <= Date.now()) return denied();
        const controlsForReader = workReportStageEnabled('P3') ? view.controls : undefined;
        const interactive = !download && (actions.includes('download') || controlsForReader?.choices.length || controlsForReader?.inputs.length);
        let html = view.html;
        if (interactive) {
            const opaque = await new EncryptJWT({ revision: grant.grantRevision, subject, reader })
                .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
                .setAudience(grant.id)
                .setExpirationTime(Math.floor(until / 1000))
                .encrypt(formKey(grant.encryptedToken));
            const controls = publicControls(controlsForReader, cfg.locale ?? 'en', opaque, actions.includes('download'));
            html = html.replace('</header>', () => '</header>' + controls);
        }
        if (reader && !download && actions.some(action => action !== 'download')) {
            const team = await db.organizations.getOrganizationBySlugOrId(grant.organizationId);
            if (!team || team.id !== grant.organizationId) return denied();
            const path = '/' + encodeURIComponent(team.slug || team.id) + '/reports/shared/' + encodeURIComponent(grant.id);
            html = html.replace(
                '</header>',
                () => '<a href="' + escapeHtml(path) + '">' + escapeHtml(translate(cfg.locale ?? 'en', 'ReportGrant.openWorkspace')) + '</a></header>',
            );
        }
        await db.reportShares.recordEvent({ shareId: grant.id, actorId: reader ?? null, operation: download ? 'download' : 'read' });
        const ancestors = grant.kind === 'embed' ? grant.origin : "'none'";
        return new Response(html, {
            headers: {
                ...readHeaders,
                ...(download ? { 'Content-Disposition': 'attachment; filename="report.html"' } : {}),
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action ${interactive ? "'self'" : "'none'"}; frame-ancestors ${ancestors}; sandbox${interactive ? ' allow-forms' : ''}${actions.includes('download') ? ' allow-downloads' : ''}`,
            },
        });
    } catch {
        return denied();
    }
}
