import { ActionError, type ActionContext } from '@dory/actions';
import { getRuntimeForServer, isBillingEnabledForServer, isServerAppsEnabled } from '@dory/shared/runtime';
import { hasCapability, type OrganizationCapability } from '@dory/shared/types/organization';
import { z } from 'zod';

import { driverSupportsDataImport } from '@/lib/client/import-capabilities';
import { pageCapability } from '@/lib/organization/feature-navigation';
import { canUseQueryAuditForOrganization } from '@/lib/server/query-audit/entitlement';
import { defineWebAction } from '../../define-web-action';
import { readWorkspace } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';

type Context = ActionContext<WebActionServices>;
// Only direct landing pages. Detail pages require a resource picked from its
// parent page. Never construct a destination from a model-supplied URL or slug.
const workspace = ['work', 'connections', 'reports', 'knowledge', 'comparisons', 'comparisons/new', 'data-compare', 'instance-diagnostics', 'migrations', 'artifacts', 'agent-runs', 'query-audit', 'apps'];
const settings: Record<string, OrganizationCapability> = {
    profile: 'workspace.read',
    appearance: 'workspace.read',
    editor: 'workspace.read',
    data: 'workspace.read',
    shortcuts: 'workspace.read',
    organization: 'organization.read',
    ai: 'aiSettings.manage',
    storage: 'organization.read',
    members: 'member.read',
    roles: 'ac.read',
    'agent-access': 'workspace.read',
    skills: 'workspace.read',
    'external-mcp': 'workspace.read',
    cli: 'workspace.read',
    billing: 'workspace.read',
    about: 'workspace.read',
};
const sourcePages = [
    'explorer',
    'sql-console',
    'chatbot',
    'import',
    'import/new',
    'privileges',
    'monitoring/overview',
    'monitoring/slow-queries',
    'monitoring/error-queries',
    'monitoring/logs',
];
const segment = z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^(?!\.{1,2}$)[^/\\\p{Cc}]+$/u);
const tenant = z.object({ id: z.string(), slug: segment.nullish() });

async function organizationPath(ctx: Context) {
    // Desktop workspaces can exist only in the signed-in snapshot.
    const snapshot = tenant.safeParse('organization' in ctx.access ? ctx.access.organization : undefined);
    const org = snapshot.success ? snapshot.data : await ctx.services.db.organizations.getOrganizationBySlugOrId(ctx.organizationId);
    if (org && org.id !== ctx.organizationId) throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Workspace unavailable.');
    const slug = segment.safeParse(org?.slug);
    return '/' + encodeURIComponent(slug.success ? slug.data : segment.parse(ctx.organizationId)) + '/';
}

function canOpen(ctx: Context, feature: string, connection = false) {
    const permission = connection ? pageCapability('/org/id/' + feature, 'id') : pageCapability('/org/' + feature);
    return !!permission && hasCapability(ctx.access.permissions, permission);
}

function sourceFeatures(ctx: Context, sources: string[] | null, driver?: string) {
    const write = allowedSources(ctx, 'write');
    const canImport = !write || write.some(id => !sources || sources.includes(id));
    return sourcePages.flatMap(feature => {
        if (!canOpen(ctx, feature, true)) return [];
        const operational = feature.startsWith('monitoring/') || feature === 'privileges';
        const importing = feature === 'import' || feature === 'import/new';
        if (driver && ((operational && driver !== 'clickhouse') || (importing && !driverSupportsDataImport(driver)))) return [];
        if (feature === 'import/new' && !canImport) return [];
        const requires = operational ? 'ClickHouse connection' : importing ? 'Connection supporting data import' : 'Connection';
        return [{ feature, requires }];
    });
}

export const catalogWorkspaceAction = defineWebAction({
    id: 'catalog.workspace',
    domain: 'catalog',
    kind: 'query',
    risk: 'read',
    actors: ['agent', 'mcp'],
    permissions: readWorkspace,
    scopes: ['read'],
    scopeAliases: { read: ['write'] },
    inputSchema: z
        .strictObject({ connectionId: segment.optional() })
        .describe(
            'Find workspace and settings links for interactive steps. Supply a connectionId to resolve supported Explorer, SQL console, import, monitoring and account management pages.',
        ),
    outputSchema: z.object({
        pages: z.array(z.object({ feature: z.string(), path: z.string() })),
        connectionFeatures: z
            .array(z.object({ feature: z.string(), requires: z.string() }))
            .optional()
            .describe('Supply an authorized connectionId to resolve these pages.'),
    }),
    handler: async (ctx, { connectionId }) => {
        const { db, analysisScope } = ctx.services;
        const { permissions } = ctx.access;
        const allowed = allowedSources(ctx);
        const selected = analysisScope?.connectionIds.filter(id => !allowed || allowed.includes(id)) ?? allowed;
        const canRead = permissions.connection.read && (!selected || selected.length > 0);
        let driver: string | undefined;
        if (connectionId) {
            if (canRead && (!selected || selected.includes(connectionId))) {
                driver = (await db.connections.getById(ctx.organizationId, connectionId))?.connection.type;
            }
            if (!driver) throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Connection unavailable.');
        }

        const runtime = ctx.runtime === 'headless' ? (getRuntimeForServer() ?? ctx.runtime) : (ctx.runtime ?? getRuntimeForServer() ?? 'web');
        const device = 'isDeviceWorkspace' in ctx.access && ctx.access.isDeviceWorkspace === true;
        const desktop = runtime === 'desktop' || (runtime === 'headless' && (device || ('source' in ctx.access && ctx.access.source === 'desktop_cloud')));
        const [base, guest, audit] = await Promise.all([
            organizationPath(ctx),
            device ? !ctx.access.role : db.organizations.resolveAnonymousAccess(ctx.organizationId, ctx.userId),
            permissions.audit.read && canUseQueryAuditForOrganization(ctx.organizationId),
        ]);
        const features = workspace.filter(feature => {
            if (!canOpen(ctx, feature)) return false;
            if (feature === 'query-audit') return audit;
            if (feature === 'apps') return desktop || (!guest && isServerAppsEnabled());
            if (feature === 'comparisons/new') return permissions.comparison.write;
            return true;
        });
        for (const [section, capability] of Object.entries(settings)) {
            if (!hasCapability(permissions, capability)) continue;
            if (desktop && ['members', 'roles'].includes(section)) continue;
            if (!desktop && guest && ['organization', 'ai', 'storage', 'members', 'roles'].includes(section)) continue;
            // Personal extensions require a signed-in user on both Web and Desktop.
            if (guest && (section === 'skills' || section === 'external-mcp')) continue;
            // The billing page is viewable by signed-in members. Its controls separately require billing.manage.
            if (section === 'billing' && (guest || !(desktop || (runtime === 'web' && isBillingEnabledForServer())))) continue;
            features.push('settings/' + section);
        }
        const pages = features.map(feature => ({ feature, path: base + feature }));
        const sources = canRead ? sourceFeatures(ctx, connectionId ? [connectionId] : selected, driver) : [];
        if (!connectionId) return { pages, connectionFeatures: sources };
        const prefix = base + encodeURIComponent(connectionId) + '/';
        return { pages: [...pages, ...sources.map(({ feature }) => ({ feature, path: prefix + feature }))] };
    },
});
