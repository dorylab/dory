import { resolveDesktopTicketAccess } from '../../../../apps/web/lib/server/authz/desktop-ticket-client';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { createHash, randomBytes } from 'node:crypto';
import { buildMcpAuthContextForToken, MCP_PERSONAL_MEMORY_SCOPE, type McpAuthContext } from '../../../../apps/web/lib/server/mcp/auth';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { DBService } from '@dory/database';
import type { McpAccessTokenRecord } from '@dory/database/postgres/impl/mcp';
import type { OrganizationPermissionMap, OrganizationRole } from '@dory/shared/types/organization';

export { MCP_PERSONAL_MEMORY_SCOPE };

export const MCP_TOKEN_PREFIX = 'dory_mcp_';

export const MCP_DEFAULT_SCOPES = ['read', 'write', 'local_ai:run'] as const;

export type DoryOrganizationAccess = {
    source: 'local' | 'desktop_cloud';
    organizationId: string;
    userId: string;
    isMember: boolean;
    role: OrganizationRole | null;
    permissions: OrganizationPermissionMap;
    organization: {
        id: string;
        slug?: string | null;
        name?: string | null;
    } | null;
};

export type DoryMcpAuthContext = Omit<McpAuthContext, 'tokenId'> & { tokenId: string | null };

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value : null;
}

function parseSnapshotOrganization(value: unknown): DoryOrganizationAccess['organization'] {
    const record = asRecord(value);
    if (!record) return null;
    const id = asString(record.id);
    if (!id) return null;

    return {
        id,
        slug: asString(record.slug),
        name: asString(record.name),
    };
}

function parseSnapshotAccess(value: unknown): DoryOrganizationAccess | null {
    const record = asRecord(value);
    if (!record) return null;

    const organizationId = asString(record.organizationId);
    const userId = asString(record.userId);
    const permissions = asRecord(record.permissions);
    if (!organizationId || !userId || !permissions || typeof record.isMember !== 'boolean') return null;

    return {
        source: record.source === 'local' ? 'local' : 'desktop_cloud',
        organizationId,
        userId,
        isMember: record.isMember,
        role: asString(record.role),
        permissions: permissions as OrganizationPermissionMap,
        organization: parseSnapshotOrganization(record.organization),
    };
}

export function readDesktopAuthSnapshotAccess(options: { userDataDir?: string | null; now?: number } = {}) {
    const userDataDir = options.userDataDir ?? process.env.DORY_DESKTOP_USER_DATA_PATH;
    if (!userDataDir) return null;

    const snapshotPath = path.join(userDataDir, 'desktop-auth-snapshot.json');
    if (!existsSync(snapshotPath)) return null;

    try {
        const record = asRecord(JSON.parse(readFileSync(snapshotPath, 'utf8')));
        if (!record || record.version !== 1) return null;

        const userRecord = asRecord(record.user);
        const userId = asString(userRecord?.id);
        const activeOrganizationId = asString(record.activeOrganizationId);
        const access = parseSnapshotAccess(record.access);
        if (!userId || !activeOrganizationId || !access || access.userId !== userId || access.organizationId !== activeOrganizationId) return null;

        return {
            userId,
            organizationId: activeOrganizationId,
            access,
        };
    } catch {
        return null;
    }
}

export async function resolveDoryOrganizationAccess(db: DBService, organizationId: string, userId: string): Promise<DoryOrganizationAccess> {
    const desktop = getRuntimeForServer() === 'desktop' || process.env.DORY_STORAGE_PROFILE === 'desktop';
    const access = desktop ? await resolveDesktopTicketAccess(organizationId, userId) : await db.organizations.resolveAccess(organizationId, userId);
    if (!access) throw Object.assign(new Error('Organization access denied.'), { status: 403, code: 'MCP_FORBIDDEN' });
    return access;
}

export function hashMcpToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
}

export function generateMcpToken() {
    return `${MCP_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

async function requirePersonalTokenAccess(db: DBService, organizationId: string, userId: string) {
    const access = await resolveDoryOrganizationAccess(db, organizationId, userId);
    if (!access.isMember) throw Object.assign(new Error('Organization access denied.'), { status: 403 });
}

export async function listDoryMcpTokens(db: DBService, organizationId: string, userId: string) {
    await requirePersonalTokenAccess(db, organizationId, userId);
    return db.mcp.listTokensForUser(organizationId, userId);
}

export async function revokeDoryMcpToken(db: DBService, organizationId: string, userId: string, id: string) {
    await requirePersonalTokenAccess(db, organizationId, userId);
    return db.mcp.revokeToken(organizationId, id, userId);
}

export async function createDoryMcpToken(input: { db: DBService; organizationId: string; userId: string; name?: string | null; scopes?: string[] | null }) {
    // The headless identity may be a bootstrap fallback, not a user login.
    if (input.scopes?.includes(MCP_PERSONAL_MEMORY_SCOPE))
        throw Object.assign(new Error('Personal memory requires an explicit Dory login. Use dory mcp login --personal-memory.'), { status: 403 });
    await requirePersonalTokenAccess(input.db, input.organizationId, input.userId);
    const token = generateMcpToken();
    const record = await input.db.mcp.createToken({
        organizationId: input.organizationId,
        createdByUserId: input.userId,
        name: input.name?.trim() || 'Dory MCP',
        scopes: input.scopes?.length ? input.scopes : [...MCP_DEFAULT_SCOPES],
        tokenHash: hashMcpToken(token),
        tokenPrefix: token.slice(0, MCP_TOKEN_PREFIX.length + 8),
    });

    return { token, record };
}

export async function buildDoryMcpAuthContextForTokenRecord(
    db: DBService,
    record: McpAccessTokenRecord,
    options: { requestOrigin?: string | null; workspaceOrigin?: string | null } = {},
): Promise<DoryMcpAuthContext> {
    const result = await buildMcpAuthContextForToken(record, {
        resolveAccess: (organizationId, userId) => resolveDoryOrganizationAccess(db, organizationId, userId),
        resolvePrincipal: (organizationId, principalId) => db.mcp.getAgentPrincipal(organizationId, principalId),
    });
    if (!result.ok) throw Object.assign(new Error(result.message), { status: result.status, code: result.status === 401 ? 'MCP_INVALID_TOKEN' : 'MCP_FORBIDDEN' });
    return { ...result.context, ...options };
}

export async function authenticateDoryMcpToken(
    db: DBService,
    token: string,
    options: { requestOrigin?: string | null; workspaceOrigin?: string | null } = {},
): Promise<{ auth: DoryMcpAuthContext; record: McpAccessTokenRecord }> {
    const normalized = token.trim();
    if (!normalized.startsWith(MCP_TOKEN_PREFIX)) {
        throw Object.assign(new Error('Invalid MCP bearer token.'), { status: 401, code: 'MCP_INVALID_TOKEN' });
    }

    const record = await db.mcp.getActiveTokenByHash(hashMcpToken(normalized));
    if (!record) {
        throw Object.assign(new Error('Invalid MCP bearer token.'), { status: 401, code: 'MCP_INVALID_TOKEN' });
    }

    await db.mcp.markTokenUsed(record.id);
    return {
        record,
        auth: await buildDoryMcpAuthContextForTokenRecord(db, record, options),
    };
}

export async function getFirstActiveDoryMcpToken(db: DBService, organizationId: string, userId: string) {
    const tokens = await listDoryMcpTokens(db, organizationId, userId);
    return tokens.find(token => token.enabled && !token.revokedAt && !token.scopes.includes(MCP_PERSONAL_MEMORY_SCOPE)) ?? null;
}
