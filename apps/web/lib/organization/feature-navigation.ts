import { hasCapability, type OrganizationCapability, type OrganizationPermissionMap } from '@dory/shared/types/organization';

const organizationPages: Record<string, OrganizationCapability> = {
    connections: 'connection.read',
    work: 'work.read',
    'data-agent': 'work.read',
    reports: 'report.read',
    knowledge: 'knowledge.read',
    comparisons: 'comparison.read',
    compare: 'comparison.read',
    migrations: 'sql.write',
    artifacts: 'artifact.read',
    'agent-runs': 'runHistory.read',
    'query-audit': 'audit.read',
    import: 'imports.run',
    'data-compare': 'data.read',
    'instance-diagnostics': 'monitoring.read',
};
const connectionPages: Record<string, OrganizationCapability> = {
    apps: 'data.read',
    'sql-console': 'sql.read',
    explorer: 'data.read',
    chatbot: 'work.read',
    import: 'imports.run',
    monitoring: 'monitoring.read',
    privileges: 'databaseAccounts.manage',
};

export function pageCapability(path: string, connectionId?: string) {
    const [, , section, child] = path.split('/');
    if (!connectionId && section === 'apps') return 'workspace.read';
    return connectionId && section === connectionId ? connectionPages[child] : organizationPages[section];
}

export function firstWorkspacePage(permissions?: OrganizationPermissionMap) {
    return Object.entries(organizationPages).find(([, cap]) => permissions && hasCapability(permissions, cap))?.[0] ?? 'settings';
}
