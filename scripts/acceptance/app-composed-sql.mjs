// node scripts/acceptance/app-composed-sql.mjs apps/electron/dist/mac-arm64/Dory.app
// Test-only binding. A driverless manifest describes the views for the existing built-in
// DuckDB demo. No workspace, permissions, connection or SQL responses are injected.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright';
import { isPluginConnection, manifestSchema } from '@dory/app-protocol';
import { hasCapability } from '@dory/shared/types/organization';
import { isConnectionDriverType } from '@dory/drivers/core/driver-types';
import { allowsConnectionPath, appMenuViews } from '../../apps/web/lib/apps/navigation.ts';
import { pageCapability } from '../../apps/web/lib/organization/feature-navigation.ts';

const { workspace, driver } = manifestSchema.parse(JSON.parse(await readFile(new URL('../../tests/fixtures/apps/composed-sql/dory.manifest.json', import.meta.url), 'utf8')));
assert.equal(workspace.mode, 'composed');
assert.equal(driver, undefined);
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.ok(process.argv[2], 'Pass the signed test build of Dory.app');
const bundle = await realpath(process.argv[2]);
assert.ok(!bundle.includes('/Applications/'), 'Run a disposable build');
execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
assert.equal(signature.status, 0);
assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
assert.match(signature.stderr, /flags=.*\(runtime\)/);
const profileId = 'com.dory.composed.' + randomUUID();
const scheme = 'dory-composed-' + randomUUID();
const app = await _electron.launch({
    executablePath: path.join(bundle, 'Contents/MacOS/Dory'),
    env: {
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: 'en_US.UTF-8',
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        DORY_DISTRIBUTION: 'beta',
        DORY_ELECTRON_APP_ID: profileId,
        DORY_PROTOCOL_SCHEME: scheme,
    },
    timeout: 90000,
});
let profile;
let page;
try {
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), profileId);
    assert.ok(await app.evaluate(({ app }) => app.isPackaged));
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(30000);
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    await page.getByTestId('guest-sign-in').click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(?:connections|work)$/, { timeout: 60000 });
    const root = new URL('/' + new URL(page.url()).pathname.split('/')[1] + '/', page.url());
    await page.goto(new URL('connections', root).href);
    const demo = page.getByTestId('connection-card').filter({ hasText: 'Hacker News Demo' });
    const id = await demo.getAttribute('data-connection-id');
    assert.ok(id && !isPluginConnection(id));
    const { permissions, type } = await page.evaluate(async id => {
        const access = await fetch('/api/organization/access').then(response => response.json());
        const list = await fetch('/api/actions/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actionId: 'connection.list', input: {} }),
        }).then(response => response.json());
        return { permissions: access.data.access.permissions, type: list.data.connections.find(item => item.connection.id === id)?.connection.type };
    }, id);
    assert.equal(type, 'duckdb');
    assert.ok(isConnectionDriverType(type));
    // BaseDriver is SQL-capable. Use its real organization grant to resolve the fixture.
    const features = { capabilities: ['catalog.list', 'schema.read', 'data.scan', 'sql.query'], methods: [] };
    const binding = workspace.views.find(view => view.builtin === 'dory.sql-console');
    assert.ok(binding);
    const sqlPath = root.pathname + encodeURIComponent(id) + '/' + binding.builtin.slice('dory.'.length);
    const required = pageCapability(sqlPath, id);
    assert.equal(required, 'sql.read');
    const views = appMenuViews(workspace, features, hasCapability(permissions, required));
    assert.deepEqual(
        views.map(view => view.id),
        ['overview', 'inspect', 'query'],
    );
    assert.ok(views.includes(binding));
    assert.ok(!appMenuViews(workspace, features, false).some(view => view.builtin === 'dory.sql-console'));
    assert.ok(!appMenuViews(workspace, { ...features, capabilities: ['data.scan'] }, true).some(view => view.builtin === 'dory.sql-console'));
    assert.ok(allowsConnectionPath(sqlPath, id, true));
    console.log('Composed menu verified on the authenticated DuckDB demo');
    await page.goto(new URL(id + '/explorer', root).href);
    await page.locator('a[href="' + sqlPath + '"]').click();
    await page.waitForURL(url => url.pathname === sqlPath);
    await page
        .getByRole('button', { name: /^(New console|Add tab|新建控制台|新建标签页|新建查询)$/ })
        .first()
        .click();
    const editor = page.locator('.monaco-editor').first();
    await editor.locator('.view-lines').click();
    await page.keyboard.press('Meta+a');
    await page.keyboard.insertText('SELECT count(distinct snapshot_at) AS snapshots FROM hacker_news.top_rankings;');
    await editor.getByText('snapshots', { exact: true }).first().waitFor();
    const [query] = await Promise.all([page.waitForResponse('**/api/sql-console/query/stream'), page.getByTestId('run-query').filter({ visible: true }).click()]);
    assert.ok(query.ok());
    const results = page.getByTestId('result-table');
    await results
        .getByRole('tab', { name: /^(Result|结果)\s*1/ })
        .first()
        .click();
    await results.getByText('720', { exact: true }).first().waitFor();
    console.log('Real SQL Console returned 720 DuckDB snapshots');
} catch (error) {
    if (page)
        console.error(
            (
                await page
                    .locator('body')
                    .innerText({ timeout: 2000 })
                    .catch(() => '')
            ).slice(-600),
        );
    throw error;
} finally {
    await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
    await app.close();
    if (profile && path.basename(profile) === profileId) await rm(profile, { recursive: true, force: true });
}
