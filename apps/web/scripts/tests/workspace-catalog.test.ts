import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import type { ActionContext } from '@dory/actions';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import { eq } from 'drizzle-orm';
import type { WebActionServices } from '@/lib/actions/server/types';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

// A direct URL must never be manufactured for a resource the user did not select.
// Each detail route must have a registered landing page to pick a real resource.
const details: Record<string, string[]> = {
    'agent-runs': ['agent-runs/[workId]', 'agent-runs/[workId]/workspace/[connectionId]'],
    apps: ['apps/run/[standaloneAppId]/[viewId]', '[connectionId]/apps/[viewId]', '[connectionId]/apps/[viewId]/[extensionViewId]'],
    artifacts: ['artifacts/[artifactId]', 'artifacts/[artifactId]/workspace/[connectionId]'],
    comparisons: ['comparisons/[comparisonId]', 'comparisons/[comparisonId]/edit', 'comparisons/[comparisonId]/runs/[runId]'],
    knowledge: ['knowledge/[knowledgeModelId]'],
    reports: ['reports/[documentId]', 'reports/[documentId]/workspace', 'reports/[documentId]/workspace/[artifactId]'],
    '[connectionId]/import': ['import/[runId]', '[connectionId]/import/[runId]'],
    '[connectionId]/privileges': ['[connectionId]/privileges/role/[name]', '[connectionId]/privileges/user/[name]'],
};
const redirects = ['', 'ai-usage', 'data-agent', 'import', '[connectionId]/monitoring', 'settings', 'settings/invitations', 'settings/query-audit'];
const excluded = ['snake', 'apps/dev/[devId]/[devViewId]'];
// Session entry points, onboarding, authorization and the component gallery
// are outside a selected workspace. A new top-level product page needs review.
const outsideWorkspace = ['', 'charts', 'create-organization', 'mcp/authorize', 'organization/accept-invitation', 'reset-password', 'sign-in', 'sign-up', 'welcome'];

async function productRoutes() {
    const files = await readdir(new URL('../../app/', import.meta.url), { recursive: true });
    return files
        .flatMap(file => {
            const parts = file.split(sep);
            if (!/^page\.(tsx?|jsx?)$/.test(parts.pop() ?? '') || parts.some(part => part.startsWith('@') || part.startsWith('_'))) return [];
            const route = parts.filter(part => !/^\(.*\)$/.test(part) && part !== '[[...slug]]');
            if (route[0] === '[organization]') return [route.slice(1).join('/')];
            assert.ok(outsideWorkspace.includes(route.join('/')), 'Unregistered product page ' + file);
            return [];
        })
        .sort();
}

test('catalog.workspace covers the workspace routes and only links to authorized destinations', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-workspace-catalog-'));
    const saved = { ...process.env };
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(directory, 'database');
    process.env.DORY_LICENSE = 'enterprise';
    delete process.env.DATABASE_URL;
    delete process.env.DORY_APPS_ENABLED;
    delete process.env.STRIPE_SECRET_KEY;
    const { bootstrapDoryRuntime, shutdownDoryRuntime, createHeadlessUserActionContext } = await import('@dory/server-core/runtime');
    const { executeAction } = await import('@/lib/actions/server/execute');
    t.after(async () => {
        await shutdownDoryRuntime();
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await rm(directory, { recursive: true, force: true });
    });
    const { db, identity } = await bootstrapDoryRuntime({ profile: 'headless', userDataDir: directory });
    const { userId, organizationId } = identity;
    const org = await db.organizations.getOrganizationBySlugOrId(organizationId);
    assert.ok(org?.slug && org.slug !== organizationId);
    const base = '/' + org.slug + '/';
    const create = async (type: 'clickhouse' | 'sqlite' | 'doris') =>
        (
            await db.connections.create(userId, organizationId, {
                connection: { organizationId, type, engine: type, name: type, host: null, port: null },
                identities: [],
            })
        ).connection.id;
    const source = await create('clickhouse');
    const sqlite = await create('sqlite');
    const noImport = await create('doris');
    type Context = ActionContext<WebActionServices>;
    const context = await createHeadlessUserActionContext({ db, ...identity });
    const web: Context = { ...context, runtime: 'web', actor: { type: 'mcp', scopes: ['read'] } };
    const desktop: Context = { ...context, runtime: 'desktop', actor: { type: 'agent', scopes: ['read', 'write'] } };
    type Catalog = { pages: { feature: string; path: string }[]; connectionFeatures?: { feature: string; requires: string }[] };
    const read = async (ctx: Context, input: Record<string, unknown> = {}) => (await executeAction<Catalog>(ctx, 'catalog.workspace', input)).data;
    const names = async (ctx: Context, connectionId: string) => new Set((await read(ctx, { connectionId })).pages.map(page => page.feature));

    await t.test('workspace settings require a signed-in web account and remain available for a local desktop guest', async () => {
        const browser = await names(web, source);
        const local = await names(desktop, source);
        assert.ok(!browser.has('settings/ai'));
        assert.ok(local.has('settings/ai') && !local.has('settings/billing'));
        for (const feature of ['settings/skills', 'settings/external-mcp']) {
            assert.ok(!browser.has(feature) && !local.has(feature), feature);
        }
    });
    const { getClient } = await import('@dory/database/postgres/client');
    const { user } = await import('@dory/database/postgres/schemas');
    await (await getClient()).update(user).set({ isAnonymous: false }).where(eq(user.id, userId));

    await t.test('every published product page has an entry, parent or explicit exclusion', async () => {
        const routes = new Set<string>();
        for (const ctx of [web, desktop]) {
            const { pages } = await read(ctx, { connectionId: source });
            assert.equal(new Set(pages.map(page => page.path)).size, pages.length);
            for (const page of pages) {
                assert.ok(page.path.startsWith(base), page.path);
                const route = page.path.slice(base.length).replace(source + '/', '[connectionId]/');
                assert.equal(route.replace('[connectionId]/', ''), page.feature);
                routes.add(route);
            }
        }
        for (const parent of Object.keys(details)) assert.ok(routes.has(parent), 'Missing parent ' + parent);
        assert.deepEqual([...routes, ...Object.values(details).flat(), ...redirects, ...excluded].sort(), await productRoutes());
    });

    await t.test('runtime settings, license, role and driver capabilities match navigation', async () => {
        const webPages = await names(web, source);
        const desktopPages = await names(desktop, source);
        for (const feature of ['settings/roles', 'settings/members']) {
            assert.ok(webPages.has(feature));
            assert.ok(!desktopPages.has(feature));
        }
        for (const feature of ['apps', 'settings/billing']) {
            assert.ok(!webPages.has(feature));
            assert.ok(desktopPages.has(feature));
        }
        assert.ok(webPages.has('query-audit'));
        process.env.DORY_LICENSE = 'oss';
        assert.ok(!(await names(web, source)).has('query-audit'));
        process.env.DORY_LICENSE = 'enterprise';
        const member = await names({ ...web, access: { isMember: true, role: 'dataAnalyst', permissions: getOrganizationPermissionMap('dataAnalyst') } }, source);
        for (const feature of ['comparisons/new', 'monitoring/overview', 'privileges', 'settings/ai', 'settings/roles', 'import/new']) assert.ok(!member.has(feature), feature);
        assert.ok(member.has('comparisons') && member.has('sql-console'));
        for (const feature of ['settings/skills', 'settings/external-mcp']) {
            assert.ok(webPages.has(feature) && desktopPages.has(feature) && member.has(feature), feature);
        }
        await assert.rejects(read({ ...web, access: { isMember: true, role: 'viewer', permissions: getOrganizationPermissionMap('viewer') } }), { code: 'ACTION_FORBIDDEN' });
        const unbound = await read(web);
        assert.ok(unbound.connectionFeatures?.some(item => item.feature === 'monitoring/overview' && item.requires.includes('ClickHouse')));
        assert.ok(unbound.connectionFeatures?.some(item => item.feature === 'import/new'));
        assert.ok(!unbound.pages.some(page => page.feature === 'import'));
        const local = await names(web, sqlite);
        assert.ok(local.has('import') && local.has('import/new'));
        assert.ok(!local.has('privileges') && !local.has('monitoring/overview'));
        assert.ok(!(await names(web, noImport)).has('import/new'));
    });

    await t.test('tenant, token, selected sources and write grants constrain generated links', async () => {
        const denied = { code: 'ACTION_RESOURCE_FORBIDDEN' };
        const input = { connectionId: source };
        const restricted = { ...web, access: { ...web.access, sourceScope: { read: [source], write: [] } } };
        const visible = await names(restricted, source);
        assert.ok(visible.has('import') && !visible.has('import/new'));
        await assert.rejects(read(restricted, { connectionId: sqlite }), denied);
        await assert.rejects(read({ ...desktop, actor: { ...desktop.actor, metadata: { allowedConnectionIds: [] } } }, input), denied);
        await assert.rejects(read({ ...web, services: { db, analysisScope: { connectionIds: [sqlite] } } }, input), denied);
        await assert.rejects(read(web, { connectionId: 'missing' }), denied);
        await assert.rejects(read(web, { connectionId: '..' }), { code: 'ACTION_INPUT_INVALID' });
        await assert.rejects(read(web, { organizationId: 'other' }), { code: 'ACTION_INPUT_INVALID' });
        const mismatch = { ...web.access, organization: { id: 'other', slug: 'different-org' } };
        await assert.rejects(read({ ...web, access: mismatch }), denied);
        const snapshot = { ...desktop.access, organization: { id: organizationId, slug: 'local workspace' }, isDeviceWorkspace: true };
        const { pages } = await read({ ...desktop, runtime: 'headless', access: snapshot });
        assert.ok(pages.every(page => page.path.startsWith('/local%20workspace/')));
        assert.ok(!pages.some(page => page.feature === 'settings/members'));
    });
});
