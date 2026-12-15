'use client';

import type { OrganizationGrants, OrganizationPermissionMap, OrganizationRole } from '@dory/shared/types/organization';

import type { SourceDirectory, SourcePolicy, SourceScope } from '@dory/shared/types/source-scope';

type FetchMethod = 'GET' | 'POST' | 'PATCH';
const REQUEST_TIMEOUT_MS = 10000;

async function parseResponse<T>(response: Response): Promise<T> {
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const message =
            (payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string' && payload.message) ||
            (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string' && payload.error) ||
            'Request failed';
        throw new Error(message);
    }

    return payload as T;
}

function createRequestSignal(timeoutMs: number): AbortSignal | undefined {
    if (typeof AbortSignal === 'undefined') {
        return undefined;
    }

    if (typeof AbortSignal.timeout === 'function') {
        return AbortSignal.timeout(timeoutMs);
    }

    return undefined;
}

async function authOrganizationRequest<T>(
    path: string,
    options?: {
        method?: FetchMethod;
        body?: Record<string, unknown>;
        query?: Record<string, string | number | boolean | null | undefined>;
    },
): Promise<T> {
    const method = options?.method ?? 'GET';
    const url = new URL(`/api/auth${path}`, window.location.origin);

    for (const [key, value] of Object.entries(options?.query ?? {})) {
        if (value === null || value === undefined || value === '') continue;
        url.searchParams.set(key, String(value));
    }

    const response = await fetch(url.toString(), {
        method,
        headers: options?.body ? { 'Content-Type': 'application/json' } : undefined,
        body: options?.body ? JSON.stringify(options.body) : undefined,
        credentials: 'include',
        signal: createRequestSignal(REQUEST_TIMEOUT_MS),
    });

    return parseResponse<T>(response);
}

async function appApiRequest<T>(
    path: string,
    options?: {
        method?: FetchMethod;
        body?: Record<string, unknown>;
        query?: Record<string, string | number | boolean | null | undefined>;
    },
): Promise<T> {
    const method = options?.method ?? 'GET';
    const url = new URL(path, window.location.origin);

    for (const [key, value] of Object.entries(options?.query ?? {})) {
        if (value === null || value === undefined || value === '') continue;
        url.searchParams.set(key, String(value));
    }

    const response = await fetch(url.toString(), {
        method,
        headers: options?.body ? { 'Content-Type': 'application/json' } : undefined,
        body: options?.body ? JSON.stringify(options.body) : undefined,
        credentials: 'include',
        signal: createRequestSignal(REQUEST_TIMEOUT_MS),
    });

    return parseResponse<T>(response);
}

export type OrganizationSummary = {
    id: string;
    name: string;
    slug: string;
    logo?: string | null;
    metadata?: Record<string, unknown> | null;
    createdAt: string | Date;
    provisioningKind?: string | null;
};

export type OrganizationMember = {
    id: string;
    organizationId: string;
    userId: string;
    role: OrganizationRole;
    createdAt: string | Date;
    status?: string | null;
    joinedAt?: string | Date | null;
    user: {
        id: string;
        name: string;
        email: string;
        image?: string | null;
    };
};

export type OrganizationInvitation = {
    id: string;
    organizationId: string;
    email: string;
    role: OrganizationRole;
    status: string;
    inviterId: string;
    expiresAt: string | Date;
    createdAt: string | Date;
    organizationName?: string;
    organizationSlug?: string;
};

export type OrganizationFull = OrganizationSummary & {
    members: OrganizationMember[];
    invitations: OrganizationInvitation[];
    ownerUserId?: string | null;
};

export type OrganizationAccessSummary = {
    sourceScope?: SourceScope | null;
    source: 'desktop_cloud' | 'local';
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

export type ResultSetStorageSettings = {
    retentionDays: number;
    defaultRetentionDays: number;
    allowedRetentionDays: number[];
    maxStorageBytes: number;
    defaultMaxStorageBytes: number;
    allowedMaxStorageBytes: number[];
    resultSetsBytes: number;
    exportsBytes: number;
    totalBytes: number;
    canManage: boolean;
};

export type ResultSetRetentionSettings = ResultSetStorageSettings;

export type ResultSetCleanupSummary = {
    scanned: number;
    deleted: number;
    deletedResultSets: number;
    deletedExports: number;
    bytesFreed: number;
    usageAfter: {
        resultSetsBytes: number;
        exportsBytes: number;
        totalBytes: number;
    };
    hasMore: boolean;
    failures: number;
};

export function slugifyOrganizationName(name: string) {
    return name
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

export function isValidOrganizationSlug(slug: string) {
    return /^[a-z0-9-]+$/i.test(slug.trim());
}

export async function listOrganizations() {
    return authOrganizationRequest<OrganizationSummary[]>('/organization/list');
}

export async function createOrganization(input: { name: string; slug: string }) {
    return appApiRequest<OrganizationSummary>('/api/organizations/create', {
        method: 'POST',
        body: {
            name: input.name,
            slug: input.slug || 'workspace',
        },
    });
}

async function resolveOrganizationIdFromQuery(query?: { organizationId?: string; organizationSlug?: string }) {
    if (query?.organizationId) {
        return query.organizationId;
    }

    if (!query?.organizationSlug) {
        return undefined;
    }

    const organizations = await listOrganizations();
    const match = organizations.find(organization => organization.slug === query.organizationSlug);

    return match?.id;
}

export async function setActiveOrganization(input: { organizationId?: string; organizationSlug?: string }) {
    const organizationId = await resolveOrganizationIdFromQuery(input);

    return authOrganizationRequest<{ organizationId: string | null }>('/organization/set-active', {
        method: 'POST',
        body: organizationId ? { organizationId } : input.organizationSlug ? {} : input,
    });
}

export async function getFullOrganization(query?: { organizationId?: string; organizationSlug?: string }) {
    const organizationId = await resolveOrganizationIdFromQuery(query);

    return authOrganizationRequest<OrganizationFull | null>('/organization/get-full-organization', {
        query: organizationId ? { organizationId } : {},
    });
}

export async function updateOrganization(input: { organizationId: string; name: string; slug: string }) {
    return authOrganizationRequest<OrganizationSummary | null>('/organization/update', {
        method: 'POST',
        body: {
            organizationId: input.organizationId,
            data: {
                name: input.name,
                slug: input.slug,
            },
        },
    });
}

export async function getResultSetRetentionSettings() {
    return getResultSetStorageSettings();
}

export async function updateResultSetRetentionSettings(input: { retentionDays: number }) {
    return updateResultSetStorageSettings(input);
}

export async function getResultSetStorageSettings() {
    return appApiRequest<ResultSetStorageSettings>('/api/organization/result-set-storage');
}

export async function updateResultSetStorageSettings(input: { retentionDays?: number; maxStorageBytes?: number }) {
    return appApiRequest<ResultSetStorageSettings>('/api/organization/result-set-storage', {
        method: 'PATCH',
        body: input,
    });
}

export async function cleanupExpiredResultSets() {
    return cleanupResultSetStorage();
}

export async function cleanupResultSetStorage() {
    return appApiRequest<ResultSetCleanupSummary>('/api/result-sets/cleanup', {
        method: 'POST',
    });
}

export async function listMembers(query?: { organizationId?: string; organizationSlug?: string }) {
    const organizationId = await resolveOrganizationIdFromQuery(query);

    return authOrganizationRequest<{ members: OrganizationMember[]; total: number }>('/organization/list-members', {
        query: organizationId ? { organizationId } : {},
    });
}

export async function inviteMember(input: { organizationId: string; email: string; role: OrganizationRole; resend?: boolean }) {
    return authOrganizationRequest<OrganizationInvitation>('/organization/invite-member', {
        method: 'POST',
        body: input,
    });
}

export async function updateMemberRole(input: { organizationId: string; memberId: string; role: OrganizationRole }) {
    return authOrganizationRequest<OrganizationMember>('/organization/update-member-role', {
        method: 'POST',
        body: input,
    });
}

export async function removeMember(input: { organizationId: string; memberIdOrEmail: string }) {
    return authOrganizationRequest<{ member: OrganizationMember }>('/organization/remove-member', {
        method: 'POST',
        body: input,
    });
}

export async function listInvitations(query?: { organizationId?: string }) {
    return authOrganizationRequest<OrganizationInvitation[]>('/organization/list-invitations', {
        query,
    });
}

export async function getInvitation(id: string) {
    return authOrganizationRequest<OrganizationInvitation>('/organization/get-invitation', { query: { id } });
}

export async function listUserInvitations(query?: { email?: string }) {
    return authOrganizationRequest<OrganizationInvitation[]>('/organization/list-user-invitations', {
        query,
    });
}

export async function cancelInvitation(input: { invitationId: string }) {
    return authOrganizationRequest<{ success?: boolean }>('/organization/cancel-invitation', {
        method: 'POST',
        body: input,
    });
}

export async function acceptInvitation(input: { invitationId: string }) {
    return authOrganizationRequest<{ member: OrganizationMember }>('/organization/accept-invitation', {
        method: 'POST',
        body: input,
    });
}

export async function rejectInvitation(input: { invitationId: string }) {
    return authOrganizationRequest<{ success?: boolean }>('/organization/reject-invitation', {
        method: 'POST',
        body: input,
    });
}

export async function getOrganizationAccess(organizationId?: string) {
    const response = await appApiRequest<{ code: number; data?: { access?: OrganizationAccessSummary } }>('/api/organization/access', {
        query: { organizationId },
    });

    if (response.code !== 0 || !response.data?.access) {
        throw new Error('Failed to resolve organization access');
    }

    return response.data.access;
}

export type RoleOption = { id?: string; role: string; permission: OrganizationGrants; builtin: boolean; manageable: boolean; assignable: boolean; count: number };
export type DirectoryMember = { id: string; userId: string; name: string; email: string; role: string; status: string | null };

export const organizationManagement = {
    members: (organizationId: string, search: string, offset: number) =>
        appApiRequest<{ members: DirectoryMember[]; total: number }>('/api/organization/members', { query: { organizationId, search, offset } }),
    roles: (organizationId: string) => appApiRequest<RoleOption[]>('/api/organization/roles', { query: { organizationId } }),
    transfer: (organizationId: string, memberId: string) => appApiRequest('/api/organization/transfer', { method: 'POST', body: { organizationId, memberId } }),
    leave: (organizationId: string) => authOrganizationRequest('/organization/leave', { method: 'POST', body: { organizationId } }),
    createRole: (organizationId: string, role: string, permission: OrganizationGrants) =>
        authOrganizationRequest<{ roleData: { id: string } }>('/organization/create-role', { method: 'POST', body: { organizationId, role, permission } }),
    sourceDirectory: (organizationId: string) => appApiRequest<SourceDirectory>('/api/organization/source-access', { query: { organizationId } }),
    roleSourceAccess: (organizationId: string, role: string) =>
        appApiRequest<SourceDirectory & { policy: SourcePolicy }>('/api/organization/source-access', { query: { organizationId, role } }),
    saveSourcePolicy: (organizationId: string, role: string, policy: SourcePolicy, roleId?: string, permission?: OrganizationGrants) =>
        appApiRequest('/api/organization/source-access', { method: 'POST', query: { organizationId }, body: { action: 'policy', role, policy, roleId, permission } }),
    updateRole: (organizationId: string, roleName: string, permission: OrganizationGrants) =>
        authOrganizationRequest('/organization/update-role', { method: 'POST', body: { organizationId, roleName, data: { permission } } }),
    deleteRole: (organizationId: string, roleName: string) => authOrganizationRequest('/organization/delete-role', { method: 'POST', body: { organizationId, roleName } }),
};
