import { z } from 'zod';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { isSameOrigin } from '@/lib/server/apps/requests';
import { externalMcpAllowed, inspectExternalMcp, normalizeMcpEndpoint } from '@/lib/server/external-mcp';

export const runtime = 'nodejs';

const kindSchema = z.enum(['skill', 'mcp']);
const idSchema = z.string().min(1).max(100);
const mutation = z.discriminatedUnion('action', [
    z.strictObject({
        action: z.literal('add'),
        kind: kindSchema,
        name: z.string().trim().min(1).max(100),
        description: z.string().trim().max(300),
        value: z.string().min(1).max(16_384),
    }),
    z.strictObject({ action: z.literal('enable'), kind: kindSchema, id: idSchema, enabled: z.boolean() }),
    z.strictObject({ action: z.literal('remove'), kind: kindSchema, id: idSchema }),
    z.strictObject({ action: z.literal('test'), kind: z.literal('mcp'), id: idSchema }),
]);

function json(body: unknown, status = 200) {
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readLimitedJson(req: Request) {
    const reader = req.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 100_000) {
                void reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(value);
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
        return null;
    } finally {
        reader.releaseLock();
    }
}

const activeTestUsers = new Set<string>();

export const GET = withUserHandler(async ({ req, db, userId, session }) => {
    if (!session?.user || isAnonymousUser(session.user)) return json({ code: 'SignIn' }, 403);
    const kind = kindSchema.safeParse(req.nextUrl.searchParams.get('kind'));
    if (!kind.success) return json({ code: 'Invalid' }, 400);
    const id = req.nextUrl.searchParams.get('id');
    if (id !== null) {
        if (kind.data !== 'skill' || !idSchema.safeParse(id).success) return json({ code: 'Invalid' }, 400);
        const item = await db.userExtensions.get(userId, 'skill', id);
        return item ? json({ content: item.value }) : json({ code: 'NotFound' }, 404);
    }
    const items = await db.userExtensions.list(userId, kind.data);
    return json({ items: items.map(({ id, name, description, enabled, value }) => ({ id, name, description, enabled, ...(kind.data === 'mcp' ? { endpoint: value } : {}) })) });
});

export const POST = withUserHandler(async ({ req, db, userId, session }) => {
    if (!session?.user || isAnonymousUser(session.user)) return json({ code: 'SignIn' }, 403);
    if (!isSameOrigin(req) || req.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ code: 'Invalid' }, 403);
    const parsed = mutation.safeParse(await readLimitedJson(req));
    if (!parsed.success) return json({ code: 'Invalid' }, 400);
    const input = parsed.data;
    const store = db.userExtensions;
    switch (input.action) {
        case 'add': {
            const value = input.kind === 'mcp' ? normalizeMcpEndpoint(input.value) : input.value.trim();
            if (!value || [input.name, input.description, value].some(field => field.includes('\0')) || Buffer.byteLength(value) > (input.kind === 'mcp' ? 2048 : 16_384)) {
                return json({ code: 'Invalid' }, 400);
            }
            if (input.kind === 'mcp' && !externalMcpAllowed(value)) return json({ code: 'McpNotApproved' }, 403);
            const item = await store.create(userId, input.kind, { name: input.name, description: input.description, value });
            return item ? json({ id: item.id }, 201) : json({ code: 'Limit' }, 409);
        }
        case 'enable': {
            const changed = await store.setEnabled(userId, input.kind, input.id, input.enabled);
            return changed ? json({ ok: true }) : json({ code: 'NotFound' }, 404);
        }
        case 'remove': {
            const removed = await store.remove(userId, input.kind, input.id);
            return removed ? json({ ok: true }) : json({ code: 'NotFound' }, 404);
        }
        case 'test': {
            const item = await store.get(userId, 'mcp', input.id);
            if (!item) return json({ code: 'NotFound' }, 404);
            if (!item.enabled || !externalMcpAllowed(item.value)) return json({ code: 'McpNotApproved' }, 403);
            if (activeTestUsers.has(userId) || activeTestUsers.size >= 8) return json({ code: 'Busy' }, 429);
            activeTestUsers.add(userId);
            try {
                return json(await inspectExternalMcp(item.value, req.signal));
            } catch {
                return json({ code: 'McpUnreachable' }, 502);
            } finally {
                activeTestUsers.delete(userId);
            }
        }
    }
});
