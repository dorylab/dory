import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DBService } from '@dory/database';
import type { Manifest } from '@getdory/app-protocol';

import { approveOrigin, serviceJson, serviceOrigin, serviceStream, testServiceOrigin } from '@dory/app-host/backend-http';

export type BackendServiceOptions = {
    db: Pick<DBService, 'apps'>;
    organizationId: string;
    userId: string;
    connectionId: string;
    manifest: Manifest;
    canEdit: boolean;
    signal: AbortSignal;
    check: () => Promise<void>;
    runtime: 'desktop' | 'web';
    secrets?: { encrypt(text: string): string; decrypt(text: string): string };
};
type Management = BackendServiceOptions & { admin: boolean; platformAdmin: boolean };
const key = z
    .string()
    .max(256)
    .refine(text => Buffer.byteLength(text) <= 256 && !text.includes('\0'));
const documentKey = key.refine(text => text.length > 0);
const alias = z.string().min(1).max(80);
const origin = z.string().max(2048).transform(serviceOrigin);
const management = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('status') }),
    z.strictObject({ action: z.literal('policy'), enabled: z.boolean(), revision: z.uuid().nullable() }),
    z.strictObject({ action: z.literal('purge'), shared: z.boolean().optional() }),
    z.strictObject({ action: z.literal('allow'), service: alias, origin, privateNetwork: z.boolean() }),
    z.strictObject({
        action: z.literal('bind'),
        service: alias,
        origin,
        secret: z
            .string()
            .min(1)
            .max(4096)
            .regex(/^[!-~]+$/)
            .optional(),
    }),
    z.strictObject({ action: z.enum(['approve', 'grant']), service: alias, bindingId: z.uuid() }),
    z.strictObject({ action: z.literal('deny'), service: alias }),
    z.strictObject({ action: z.literal('test'), service: alias }),
    z.strictObject({ action: z.literal('withdraw'), service: alias }),
    z.strictObject({ action: z.literal('revoke'), service: alias }),
    z.strictObject({ action: z.literal('unbind'), service: alias }),
]);
function requireAccess(value: unknown, code = 'FORBIDDEN'): asserts value {
    if (!value) throw Error(code);
}

// Web requires a persistent root key. Desktop supplies a different root
// protected by safeStorage. Never fall back to the process-random DS secret.
export function backendSecrets(
    encoded: string | undefined,
    purpose: 'app-backend/secrets/v1' | 'app-driver/secrets/v1' | readonly ['app-remote/v1', string, string, string] = 'app-backend/secrets/v1',
) {
    const key = Buffer.from(encoded ?? '', 'base64');
    requireAccess(key.length === 32, 'CREDENTIALS_UNAVAILABLE');
    const derived = Buffer.from(hkdfSync('sha256', key, 'Dory', typeof purpose === 'string' ? purpose : JSON.stringify(purpose), 32));
    return {
        encrypt(text: string) {
            const iv = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', derived, iv);
            const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
            return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
        },
        decrypt(text: string) {
            try {
                const bytes = Buffer.from(text, 'base64');
                const decipher = createDecipheriv('aes-256-gcm', derived, bytes.subarray(0, 12));
                decipher.setAuthTag(bytes.subarray(12, 28));
                return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
            } catch {
                throw Error('CREDENTIALS_UNAVAILABLE');
            }
        },
    };
}
function vault(ctx: BackendServiceOptions) {
    if (ctx.secrets) return ctx.secrets;
    requireAccess(ctx.runtime === 'web', 'CREDENTIALS_UNAVAILABLE');
    return backendSecrets(process.env.DS_SECRET_KEY);
}
function principal(ctx: BackendServiceOptions) {
    const { organizationId, connectionId, userId, manifest } = ctx;
    requireAccess(organizationId && connectionId && userId && manifest.backend);
    return { organizationId, connectionId, userId, appId: manifest.id };
}
function describe(ctx: BackendServiceOptions, service: string) {
    const { organizationId, appId, userId } = principal(ctx);
    const backend = ctx.manifest.backend;
    requireAccess(backend?.services && Object.hasOwn(backend.services, service));
    const spec = backend.services[service];
    // The frontend can relay data from other methods and the App's own
    // SDK permissions. Changes to either surface require fresh consent.
    const app = ctx.manifest;
    const capabilities = app.type === 'connection' ? [app.target, app.permissions] : [app.driver.id, app.driver.capabilities, app.driver.methods];
    const policy = createHash('sha256')
        .update(JSON.stringify([app.publisher, app.type, capabilities, spec, backend.methods]))
        .digest('hex');
    const binding = { organizationId, appId, owner: ctx.runtime === 'desktop' ? userId : '', service };
    return { binding, spec, policy };
}
async function status(ctx: BackendServiceOptions, service: string) {
    const { binding, policy } = describe(ctx, service);
    const store = ctx.db.apps.backend;
    const row = await store.binding(binding);
    const configured = !!row && row.policy === policy && row.credential !== null;
    const grants = configured ? await store.grants(principal(ctx), row.id) : undefined;
    return {
        service,
        origin: row?.origin ?? null,
        bindingId: row?.id ?? null,
        configured,
        granted: grants?.granted ?? false,
        approved: grants?.approved ?? false,
        grantId: grants?.grantId,
    };
}
// Data-only methods inherit the installed App's connection grant. Server-side
// persistence is a separate capability, approved by an organization admin.
// Signatures are per procedure: upgrading one never grants its new access
// implicitly or turns unrelated, already approved features off.
function signatures(ctx: BackendServiceOptions) {
    const manifest = ctx.manifest;
    return Object.entries(manifest.backend?.methods ?? {}).map(([name, method]) => ({
        name,
        storage: method.permissions.some(key => /^(kv|config)\./.test(key)),
        digest: createHash('sha256')
            .update(JSON.stringify([manifest.publisher, manifest.type, name, method]))
            .digest('hex'),
    }));
}
async function organizationPolicy(ctx: BackendServiceOptions) {
    const saved = ctx.runtime === 'web' ? await ctx.db.apps.backend.policy(principal(ctx)) : undefined;
    const enabled = saved?.enabled ?? true;
    const records = signatures(ctx);
    const approved = records.filter(row => ctx.runtime === 'desktop' || !row.storage || saved?.approved.includes(row.digest));
    return {
        revision: saved?.revision ?? null,
        enabled,
        needsApproval: approved.length !== records.length,
        methods: enabled ? approved.map(row => row.name) : [],
    };
}
async function inspect(ctx: Management) {
    const store = ctx.db.apps.backend;
    const person = principal(ctx);
    const [services, personal, shared, activity] = await Promise.all([
        Promise.all(Object.keys(ctx.manifest.backend?.services ?? {}).map(service => status(ctx, service))),
        store.usage(person, false),
        store.usage(person, true),
        store.activity(person),
    ]);
    return {
        policy: ctx.runtime === 'web' ? await organizationPolicy(ctx) : null,
        services: services.map(({ service, origin, bindingId, configured, granted, approved }) => ({ service, origin, bindingId, configured, granted, approved })),
        usage: { personal, shared },
        activity,
        admin: ctx.admin,
        platformAdmin: ctx.platformAdmin,
        canEdit: ctx.canEdit,
    };
}
export async function manageBackend(ctx: Management, input: unknown) {
    const parsed = management.safeParse(input);
    requireAccess(parsed.success, 'INVALID_REQUEST');
    const data = parsed.data;
    const store = ctx.db.apps.backend;
    const person = principal(ctx);
    await ctx.check();
    ctx.signal.throwIfAborted();
    if (data.action === 'status') return inspect(ctx);
    if (data.action === 'policy') {
        requireAccess(ctx.runtime === 'web' && ctx.admin);
        await store.configurePolicy(person, data.enabled, data.enabled ? signatures(ctx).map(row => row.digest) : [], data.revision);
        return inspect(ctx);
    }
    if (data.action === 'purge') {
        requireAccess(!data.shared || ctx.canEdit);
        await store.purge(person, !!data.shared);
        return inspect(ctx);
    }
    const { binding, spec, policy } = describe(ctx, data.service);
    const row = await store.binding(binding);
    if (data.action === 'test') {
        requireAccess(row && (ctx.platformAdmin || ctx.admin));
        await testServiceOrigin(row.origin, row.privateAddresses, ctx.signal);
        await ctx.check();
        return inspect(ctx);
    }
    if (data.action === 'allow' || data.action === 'deny') {
        requireAccess(ctx.platformAdmin);
        if (data.action === 'deny') await store.replace(binding, row?.id);
        else {
            const privateAddresses = await approveOrigin(data.origin, data.privateNetwork, ctx.signal);
            await ctx.check();
            ctx.signal.throwIfAborted();
            await store.replace(binding, row?.id, { ...binding, id: randomUUID(), origin: data.origin, privateAddresses, policy, credential: null });
        }
    } else if (data.action === 'bind' || data.action === 'unbind') {
        requireAccess(ctx.admin);
        let allowed = row;
        if (data.action === 'bind' && ctx.runtime === 'desktop' && row?.origin !== data.origin) {
            const privateAddresses = await approveOrigin(data.origin, false, ctx.signal);
            allowed = { ...binding, origin: data.origin, privateAddresses, policy, id: randomUUID(), credential: null };
        }
        requireAccess(allowed && (data.action === 'unbind' || (allowed.origin === data.origin && allowed.policy === policy)));
        const id = randomUUID();
        let credential: string | null = null;
        if (data.action === 'bind') {
            requireAccess(!!data.secret === (spec.authentication === 'bearer'), 'INVALID_REQUEST');
            credential = data.secret ? vault(ctx).encrypt(JSON.stringify([id, policy, allowed.origin, data.secret])) : '';
        }
        await ctx.check();
        ctx.signal.throwIfAborted();
        await store.replace(binding, row?.id, { ...allowed, id, credential });
    } else {
        requireAccess(row);
        if (data.action === 'grant' || data.action === 'revoke') requireAccess(ctx.admin);
        if (data.action === 'approve' || data.action === 'grant') requireAccess(row.id === data.bindingId && row.policy === policy && row.credential !== null, 'CONFLICT');
        await store.consent(person, row.id, data.action);
    }
    return inspect(ctx);
}

type Audit = { requestId: string; method: string; durationMs: number; bytes: number; code: string };
export function backendServices(ctx: BackendServiceOptions) {
    const store = ctx.db.apps.backend;
    const scope = principal(ctx);
    const targets = new Set<string>();
    async function check() {
        ctx.signal.throwIfAborted();
        await ctx.check();
        ctx.signal.throwIfAborted();
    }
    async function call(method: string, args: unknown[]): Promise<unknown> {
        await check();
        const [first, second, third] = args;
        if (method === 'kv.list') return store.keys(scope, key.parse(first ?? ''));
        if (method === 'kv.get' || method === 'config.get') {
            const doc = await store.read(scope, method === 'config.get', documentKey.parse(first));
            return method === 'kv.get' ? doc.value : doc;
        }
        if (method === 'kv.set') {
            const options = z.strictObject({ ttlMs: z.int().positive().optional() }).parse(third ?? {});
            await store.write(scope, false, documentKey.parse(first), second, options, ctx.signal);
            return null;
        }
        if (method === 'kv.delete') {
            await store.remove(scope, documentKey.parse(first), ctx.signal);
            return null;
        }
        if (method === 'config.set') {
            requireAccess(ctx.canEdit);
            const options = z.strictObject({ expectedVersion: z.int().nonnegative() }).parse(third);
            const { version } = await store.write(scope, true, documentKey.parse(first), second, options, ctx.signal);
            return { version };
        }
        requireAccess(method === 'http.request' || method === 'http.stream');
        const service = alias.parse(first);
        const operationName = alias.parse(second);
        const { body } = z.strictObject({ body: z.unknown().optional() }).parse(third ?? {});
        const { binding, spec, policy } = describe(ctx, service);
        requireAccess(Object.hasOwn(spec.operations, operationName));
        const operation = spec.operations[operationName];
        requireAccess(method !== 'http.stream' || operation.stream);
        const row = await store.binding(binding);
        requireAccess(row && row.policy === policy && row.credential !== null, 'SERVICE_UNAVAILABLE');
        const verify = async () => {
            await check();
            const current = await status(ctx, service);
            requireAccess(current.bindingId === row.id && current.granted && current.approved, 'FORBIDDEN');
        };
        await verify();
        let secret: string | undefined;
        if (spec.authentication === 'bearer') {
            const decoded: unknown = JSON.parse(vault(ctx).decrypt(row.credential));
            requireAccess(
                Array.isArray(decoded) && decoded[0] === row.id && decoded[1] === policy && decoded[2] === row.origin && typeof decoded[3] === 'string',
                'CREDENTIALS_UNAVAILABLE',
            );
            secret = decoded[3];
        }
        targets.add(row.origin);
        const input = { origin: row.origin, privateAddresses: row.privateAddresses, secret, operation, body, signal: ctx.signal, check: verify };
        if (method === 'http.stream') return serviceStream(input);
        const result = await serviceJson(input);
        await verify();
        return result;
    }
    return {
        call,
        // Executed on entry, before nested operations and before delivery.
        // A withdrawal followed by a new approval has a different grant ID,
        // even if the service binding and permissions have not changed.
        async authorize(method: string, previous?: string) {
            const methods = ctx.manifest.backend?.methods;
            requireAccess(methods && Object.hasOwn(methods, method));
            const spec = methods[method];
            const organization = await organizationPolicy(ctx);
            requireAccess(organization.methods.includes(method));
            if (spec.permissions.includes('config.write')) requireAccess(ctx.canEdit);
            const grants = await Promise.all(
                (spec.services ?? []).map(async alias => {
                    requireAccess(spec.permissions.includes('http.request') && spec.permissions.includes('data.export'));
                    const current = await status(ctx, alias);
                    requireAccess(current.configured && current.granted && current.approved && current.grantId);
                    return [alias, current.bindingId, current.grantId];
                }),
            );
            const stamp = createHash('sha256')
                .update(JSON.stringify([scope, method, organization.revision, grants]))
                .digest('hex');
            requireAccess(!previous || previous === stamp, 'SESSION_CLOSED');
            ctx.signal.throwIfAborted();
            return stamp;
        },
        async status() {
            const states = await Promise.all(Object.keys(ctx.manifest.backend?.services ?? {}).map(service => status(ctx, service)));
            return Object.fromEntries(states.map(row => [row.service, row.configured && row.granted && row.approved]));
        },
        async audit(event: Audit) {
            const { requestId, method, durationMs, bytes, code } = event;
            requireAccess(/^[\w.-]{1,128}$/.test(requestId) && /^[\w-]{1,80}$/.test(method), 'INVALID_REQUEST');
            await store.audit(scope, {
                requestId,
                method,
                code: /^[A-Z_]{2,64}$/.test(code) ? code : 'BACKEND_ERROR',
                durationMs: Math.max(0, Math.round(durationMs)),
                bytes: Math.max(0, Math.round(bytes)),
                target: [...targets].join(', ') || null,
            });
        },
    };
}
