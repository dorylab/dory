import { organizationStatements, type OrganizationCapability, type OrganizationGrants, type OrganizationPermissionResource } from '@dory/shared/types/organization';

type Level = { label: string; grants: OrganizationCapability[] };
export type RoleFeature = { label: string; levels: Level[] };
const level = (label: string, ...grants: OrganizationCapability[]): Level => ({ label, grants });
const feature = (label: string, ...levels: Level[]): RoleFeature => ({ label, levels });
const toggle = (label: string, grant: OrganizationCapability) => feature(label, level('Allowed', grant));

export const mainFeatures = [
    feature(
        'Sources',
        level('List', 'connection.read', 'workspace.read'),
        level('Browse', 'connection.read', 'workspace.read', 'data.read'),
        level('BrowseAndSave', 'connection.read', 'workspace.read', 'data.read', 'workspace.write'),
        level('Manage', 'connection.read', 'workspace.read', 'data.read', 'connection.create', 'connection.update', 'connection.delete', 'workspace.write'),
    ),
    feature('SQL', level('Query', 'sql.read'), level('ChangeData', 'sql.read', 'sql.write')),
    feature('Work', level('View', 'work.read'), level('Collaborate', 'work.read', 'work.write')),
    feature('Reports', level('View', 'report.read'), level('Edit', 'report.read', 'report.write')),
    feature(
        'Knowledge',
        level('View', 'knowledge.read'),
        level('Edit', 'knowledge.read', 'knowledge.write', 'knowledge.organize'),
        level('Manage', 'knowledge.read', 'knowledge.write', 'knowledge.organize', 'knowledge.manage'),
    ),
    toggle('Import', 'imports.run'),
    toggle('Export', 'exports.run'),
];
export const moreFeatures = [
    toggle('ShareInternal', 'report.shareInternal'),
    toggle('SharePublic', 'report.sharePublic'),
    feature('Compare', level('View', 'comparison.read'), level('Edit', 'comparison.read', 'comparison.write')),
    feature('Artifacts', level('View', 'artifact.read'), level('Edit', 'artifact.read', 'artifact.write')),
    toggle('History', 'runHistory.read'),
    toggle('Monitoring', 'monitoring.read'),
    toggle('Audit', 'audit.read'),
    toggle('DbAccounts', 'databaseAccounts.manage'),
];
export const teamFeatures = [
    feature('OrgProfile', level('View', 'organization.read'), level('Edit', 'organization.read', 'organization.update')),
    feature('Members', level('View', 'member.read'), level('Manage', 'member.read', 'member.create', 'member.update', 'member.delete')),
    feature('Invites', level('View', 'invitation.read'), level('Manage', 'invitation.read', 'invitation.create', 'invitation.cancel')),
    toggle('AI', 'aiSettings.manage'),
];
export const reservedFeatures = [
    feature('Roles', level('Manage', 'ac.read', 'ac.create', 'ac.update', 'ac.delete')),
    toggle('Transfer', 'organization.transfer'),
    toggle('DeleteOrg', 'organization.delete'),
    toggle('Billing', 'billing.manage'),
];

export function featureCapabilities(feature: RoleFeature) {
    return [...new Set(feature.levels.flatMap(level => level.grants))];
}

export function includesGrant(grants: OrganizationGrants, capability: OrganizationCapability) {
    const [resource, action] = capability.split('.');
    const actions: readonly string[] = grants[resource as OrganizationPermissionResource] ?? [];
    return actions.includes(action);
}

export function selectedLevel(feature: RoleFeature, grants: OrganizationGrants) {
    const enabled = featureCapabilities(feature).filter(capability => includesGrant(grants, capability));
    if (!enabled.length) return 'None';
    return feature.levels.find(level => enabled.length === level.grants.length && level.grants.every(cap => enabled.includes(cap)))?.label ?? 'Custom';
}

// Replace only the bits owned by this control. A partial legacy level survives edits to every other feature.
export function setFeatureGrants(grants: OrganizationGrants, controlled: OrganizationCapability[], next: OrganizationCapability[]): OrganizationGrants {
    const updated = { ...grants };
    for (const resource of Object.keys(organizationStatements) as OrganizationPermissionResource[]) {
        const actions: readonly string[] = organizationStatements[resource];
        const changed = actions.filter(action => controlled.some(cap => cap === `${resource}.${action}`));
        if (!changed.length) continue;
        const previous: readonly string[] = grants[resource] ?? [];
        const selected = actions.filter(action => (changed.includes(action) ? next.some(cap => cap === `${resource}.${action}`) : previous.includes(action)));
        if (selected.length) Object.assign(updated, { [resource]: selected });
        else delete updated[resource];
    }
    return updated;
}
