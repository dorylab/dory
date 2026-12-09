import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';

import { type ActionId } from '@dory/actions';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = {
    id: serverOnlyPath,
    filename: serverOnlyPath,
    loaded: true,
    exports: {},
} as NodeJS.Module;

const { webActionRegistry } = await import('../../lib/actions/server/registry');

function action(id: ActionId) {
    const item = webActionRegistry.get(id);
    assert.ok(item, `missing action ${id}`);
    return item;
}

test('desktop auth metadata marks local workspace actions', () => {
    assert.equal(action('connection.list').desktopAuth, 'local-workspace');
    assert.equal(action('connection.delete').desktopAuth, 'local-workspace');
    assert.equal(action('tab.list').desktopAuth, 'local-workspace');
    assert.equal(action('savedQuery.list').desktopAuth, 'local-workspace');
    assert.equal(action('schema.listTables').desktopAuth, 'local-workspace');
    assert.equal(action('schema.getGraph').desktopAuth, 'local-workspace');
    assert.equal(action('table.preview').desktopAuth, 'local-workspace');
    assert.equal(action('query.execute').desktopAuth, 'local-workspace');
    assert.equal(action('query.readOnlyExecute').desktopAuth, 'local-workspace');
    assert.equal(action('query.cancel').desktopAuth, 'local-workspace');
    assert.equal(action('chart.buildResultContext').desktopAuth, 'local-workspace');
    assert.equal(action('chart.buildChartProfile').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.create').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.update').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.get').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.run.create').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.run.get').desktopAuth, 'local-workspace');
    assert.equal(action('comparison.run.aiReview').desktopAuth, 'local-workspace');
    for (const id of [
        'knowledge.createDocumentGenerationTask',
        'knowledge.retryDocumentGenerationTask',
        'knowledge.listDocumentGenerationTasks',
        'knowledge.getDocumentGenerationTask',
    ] as const) {
        assert.equal(action(id).desktopAuth, 'local-workspace');
    }
});

test('web action context does not import desktop snapshot auth', () => {
    const source = fs.readFileSync(path.resolve('lib/actions/server/context.ts'), 'utf8');
    assert.equal(source.includes('desktop-auth-snapshot'), false);
    assert.equal(source.includes('resolveDesktopLocalActionSnapshot'), false);
});

test('desktop auth metadata keeps cloud-backed actions cloud required', () => {
    assert.equal(action('ai.tableSummary').desktopAuth, 'cloud-required');
    assert.equal(action('ai.resultInsights').desktopAuth, 'cloud-required');
    assert.equal(action('chart.runAnalysis').desktopAuth, 'cloud-required');
    assert.equal(action('query.auditSearch').desktopAuth, 'cloud-required');
});

test('desktop and web use the same authoritative action resolver', () => {
    const source = (file: string) => fs.readFileSync(path.resolve('lib/actions/server', file), 'utf8');
    assert.equal(source('context.ts'), source('context.desktop.ts'));
    assert.match(source('context.authoritative.ts'), /await resolveOrganizationAccess/);
});
