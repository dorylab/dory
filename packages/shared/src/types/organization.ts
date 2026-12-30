export const organizationStatements = {
    organization: ['read', 'update', 'delete', 'transfer'],
    member: ['read', 'create', 'update', 'delete'],
    invitation: ['read', 'create', 'cancel'],
    ac: ['read', 'create', 'update', 'delete'],
    connection: ['read', 'create', 'update', 'delete'],
    workspace: ['read', 'write'],
    work: ['read', 'write'],
    report: ['read', 'write', 'shareInternal', 'sharePublic'],
    comparison: ['read', 'write'],
    artifact: ['read', 'write'],
    runHistory: ['read'],
    data: ['read'],
    sql: ['read', 'write'],
    knowledge: ['read', 'write', 'organize', 'manage'],
    imports: ['run'],
    exports: ['run'],
    monitoring: ['read'],
    audit: ['read'],
    databaseAccounts: ['manage'],
    aiSettings: ['manage'],
    billing: ['manage'],
} as const;

export type OrganizationCapability = { [K in keyof typeof organizationStatements]: `${K}.${(typeof organizationStatements)[K][number]}` }[keyof typeof organizationStatements];
export function hasCapability(permissions: OrganizationPermissionMap, capability: OrganizationCapability) {
    const [resource, action] = capability.split('.');
    const actions: Record<string, boolean> | undefined = permissions[resource as OrganizationPermissionResource];
    return actions?.[action] === true;
}
export type OrganizationRole = string;
export type OrganizationPermissionResource = keyof typeof organizationStatements;
export type OrganizationPermissionAction = (typeof organizationStatements)[OrganizationPermissionResource][number];
export type OrganizationGrants = { [K in OrganizationPermissionResource]?: readonly (typeof organizationStatements)[K][number][] };
export type OrganizationPermissionMap = { [K in OrganizationPermissionResource]: Record<(typeof organizationStatements)[K][number], boolean> };

export const builtinGrants = {
    owner: organizationStatements,
    admin: { ...organizationStatements, organization: ['read', 'update'], billing: [] },
    member: {
        organization: ['read'],
        member: ['read'],
        workspace: ['read', 'write'],
        work: ['read', 'write'],
        report: ['read', 'write'],
        comparison: ['read', 'write'],
        artifact: ['read', 'write'],
        runHistory: ['read'],
        knowledge: ['read', 'write', 'organize'],
        connection: ['read'],
        data: ['read'],
        sql: ['read', 'write'],
    },
    // Camel case keeps this built-in distinct from every existing lowercase custom role key.
    dataAnalyst: {
        organization: ['read'],
        member: ['read'],
        workspace: ['read'],
        work: ['read', 'write'],
        report: ['read', 'write', 'shareInternal'],
        comparison: ['read'],
        artifact: ['read'],
        runHistory: ['read'],
        connection: ['read'],
        data: ['read'],
        sql: ['read'],
        exports: ['run'],
    },
    viewer: { organization: ['read'], member: ['read'], report: ['read'] },
} as const satisfies Record<string, OrganizationGrants>;

export function isBuiltinRole(role: string): role is keyof typeof builtinGrants {
    return Object.hasOwn(builtinGrants, role);
}

export function validRoleKey(value: unknown): value is string {
    return typeof value === 'string' && (isBuiltinRole(value) || (/^[a-z][a-z0-9_-]{0,63}$/.test(value) && !(value in Object.prototype)));
}

export function validCustomGrants(value: unknown): value is OrganizationGrants {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return Object.entries(value).every(([key, actions]) => {
        if (!Object.hasOwn(organizationStatements, key) || !Array.isArray(actions)) return false;
        const allowed: readonly string[] = builtinGrants.admin[key as OrganizationPermissionResource];
        return actions.every(action => key !== 'ac' && allowed.includes(action));
    });
}

export function organizationPermissionMap(grants: OrganizationGrants = {}): OrganizationPermissionMap {
    return Object.fromEntries(
        Object.entries(organizationStatements).map(([resource, actions]) => {
            const granted: readonly string[] = grants[resource as OrganizationPermissionResource] ?? [];
            return [resource, Object.fromEntries(actions.map(action => [action, granted.includes(action)]))];
        }),
    ) as OrganizationPermissionMap;
}

export function getOrganizationPermissionMap(role: string | null | undefined) {
    return organizationPermissionMap(role && isBuiltinRole(role) ? builtinGrants[role] : {});
}
