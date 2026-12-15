// Usage: node scripts/acceptance/discover-desktop.mjs /path/to/discover apps/electron/dist/mac-arm64/Dory.app [release]
// Only the release transport is substituted. Both bundles must use the test key.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';

const discover = await realpath(process.argv[2]);
const build = process.argv[4] ?? 'release';
const bundle = await realpath(process.argv[3]);
assert(!bundle.includes('/Applications/'));
const fingerprint = async () =>
    createHash('sha256')
        .update(await readFile(path.join(bundle, 'Contents/MacOS/Dory')))
        .update(await readFile(path.join(bundle, 'Contents/Resources/app.asar')))
        .digest('hex');
const original = await fingerprint();
execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
assert.match(signature.stderr, /flags=.*\(runtime\)/);
const id = 'com.dory.test.discover.' + randomUUID(),
    scheme = 'dory-discover-' + randomUUID();
const directory = path.resolve('.tmp', id);
await mkdir(directory, { recursive: true });
const filename = path.join(directory, 'otel.duckdb');
const instance = await DuckDBInstance.create(filename);
const conn = await instance.connect();
await conn.run(`CREATE TABLE events AS SELECT i AS id, (current_timestamp - floor(i/20)*interval '1 second') AS "timestamp",
    CASE WHEN i%10=0 THEN 'timeout 请求' ELSE 'request '||i END AS message, CASE WHEN i%10=0 THEN 'ERROR' ELSE 'INFO' END AS level,
    'gateway' AS service, 'trace-'||floor(i/50) AS trace_id, json_object('http.route','/api/orders','http',json_object('route','nested')) AS attributes
    FROM range(10000) r(i)`);
conn.closeSync();
instance.closeSync();
const before = createHash('sha256')
    .update(await readFile(filename))
    .digest('hex');
let app, page, profile;
async function serve(release) {
    const dir = path.join(discover, 'dist', release);
    const catalog = JSON.parse(await readFile(path.join(dir, 'catalog.json'), 'utf8'));
    const entry = catalog.apps.find(v => v.platform === 'darwin' && v.arch === 'arm64');
    assert(entry?.target);
    await app.evaluate(
        ({ protocol }, { dir, entry }) => {
            if (protocol.isProtocolHandled('https')) protocol.unhandle('https');
            protocol.handle('https', request => {
                const fs = process.getBuiltinModule('node:fs');
                const name = new URL(request.url).pathname.split('/').pop();
                if (
                    ![
                        'catalog.json',
                        'catalog.json.sig',
                        'catalog-media.json',
                        'catalog-media.json.sig',
                        'discover-logs.png',
                        'discover-details.png',
                        'discover-mapping.png',
                    ].includes(name) &&
                    request.url !== entry.url
                )
                    return new Response(null, { status: 404 });
                return new Response(fs.readFileSync(dir + '/' + name), { headers: { 'Content-Type': name.endsWith('.png') ? 'image/png' : 'application/octet-stream' } });
            });
        },
        { dir, entry },
    );
}
try {
    app = await _electron.launch({
        executablePath: path.join(bundle, 'Contents/MacOS/Dory'),
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            LANG: 'en_US.UTF-8',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
        },
        timeout: 90000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    assert(await app.evaluate(({ app }) => app.isPackaged));
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(25000);
    page.on('pageerror', error => console.warn(error.message.slice(0, 160)));
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    await serve(build);
    await page.getByTestId('guest-sign-in').click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(connections|work)$/, { timeout: 60000 });
    const org = new URL(page.url()).pathname.split('/')[1];
    const root = new URL('/' + org + '/', page.url());
    const connectionId = await page.evaluate(
        async ({ filename }) => {
            const response = await fetch('/api/actions/execute', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    actionId: 'connection.create',
                    input: {
                        payload: {
                            connection: {
                                type: 'duckdb',
                                engine: 'duckdb',
                                name: 'OTel',
                                path: filename,
                                options: JSON.stringify({ instanceOptions: { access_mode: 'READ_ONLY' } }),
                                database: 'otel',
                                status: 'Connected',
                                environment: 'test',
                            },
                            identities: [],
                            ssh: null,
                        },
                    },
                }),
            });
            const body = await response.json();
            if (!body.data?.connection?.id) throw new Error(JSON.stringify(body).slice(0, 500));
            return body.data.connection.id;
        },
        { filename },
    );
    const store = async () => page.goto(new URL('apps', root).href);
    const card = page.getByTestId('app-dory.discover');
    const status = async () =>
        await page.evaluate(async () => {
            const app = (await window.doryApps.list()).installed.find(v => v.manifest.id === 'dory.discover');
            return app?.enabled ? app.manifest.version : app ? 'disabled' : 'missing';
        });
    const manage = async (action, expected) => {
        await page.evaluate(action => window.doryApps.manage(action, 'dory.discover'), action);
        await expect.poll(status, { timeout: 40000 }).toBe(expected);
    };
    const url = new URL(connectionId + '/apps/dory.discover/discover', root);
    const link = page.locator('a[href="' + url.pathname + '"]');
    await store();
    await card.getByRole('button', { name: 'Install', exact: true }).click();
    await expect.poll(status, { timeout: 40000 }).toBe('0.1.0');
    console.log('Installed independently signed v1');
    await page.goto(new URL(connectionId + '/explorer', root).href);
    await link.first().click();
    const frame = page.frameLocator('iframe[title="Discover"]');
    const button = (name, scope = frame) => scope.getByRole('button', { name, exact: true });
    const select = async (name, value) => {
        await frame.getByRole('combobox', { name }).click();
        await frame.getByRole('option', { name: value, exact: true }).click();
    };
    await button('Create log view', frame.locator('.empty')).click();
    await select('Database', 'otel');
    await select('Table', 'events');
    await expect(frame.locator('.sample td').first()).toBeAttached({ timeout: 15000 });
    await frame.getByPlaceholder('Production Logs').fill('Gateway');
    await button('Create log view', frame.getByRole('dialog')).press('Enter');
    await expect(frame.locator('.log')).toHaveCount(100, { timeout: 15000 });
    const count = frame.locator('.histogram strong').first();
    await expect(count).toHaveText('10,000 events', { timeout: 15000 });
    console.log('Opened existing DuckDB and mapped 10,000 events');
    const search = frame.getByPlaceholder('Search log messages…');
    await search.fill('timeout');
    await search.press('Enter');
    await expect(frame.locator('mark').first()).toHaveText('timeout');
    await expect(count).toHaveText('1,000 events', { timeout: 15000 });
    await frame.locator('.log').nth(5).click();
    await button('Surrounding logs').click();
    await expect(frame.locator('.related')).toHaveCount(41, { timeout: 15000 });
    await expect(frame.locator('.related.current')).toHaveCount(1);
    await button('Log details').click();
    await button('Same trace').click();
    await expect(frame.locator('.related')).toHaveCount(50, { timeout: 15000 });
    await button('Log details').click();
    const attr = frame
        .locator('.property')
        .filter({ has: frame.getByText('http.route', { exact: true }) })
        .last();
    await button('Include', attr).click();
    await expect(frame.locator('.chip').first()).toContainText('["http.route"]');
    await button('View SQL').click();
    await expect(frame.locator('pre')).toContainText('SELECT');
    let executed = false;
    page.on('request', req => {
        if (req.url().endsWith('/api/sql-console/query/stream')) executed = true;
    });
    await button('Open in SQL Console').click();
    await page.waitForURL(url => url.pathname.endsWith('/sql-console'));
    // Monaco renders only the visible lines and can open with the cursor at the end.
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText(/SELECT|http[.]route/, { timeout: 25000 });
    await editor.click();
    await page.keyboard.press('Meta+ArrowUp');
    await expect(editor).toContainText('SELECT');
    assert(!executed);
    await link.first().click();
    await expect(search).toHaveValue('timeout', { timeout: 15000 });
    await expect(frame.locator('.chip').first()).toContainText('["http.route"]');
    console.log('Inspected surrounding logs and trace, restored filters after SQL handoff');
    await serve(build + '-v2');
    await store();
    await page.evaluate(() => window.doryApps.catalog());
    await manage('update', '0.2.0');
    await manage('rollback', '0.1.0');
    await manage('disable', 'disabled');
    await page.goto(url.href);
    await expect(page.getByRole('alert').getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 15000 });
    await expect(link).toHaveCount(0);
    await expect(page.locator('iframe[title="Discover"]')).toHaveCount(0);
    await store();
    await manage('uninstall', 'missing');
    await manage('install', '0.2.0');
    await page.goto(url.href);
    await expect(search).toHaveValue('timeout', { timeout: 20000 });
    await expect(frame.locator('.log').first()).toBeVisible();
    await expect(count).toHaveText('1,000 events', { timeout: 15000 });
    await page.screenshot({ path: '.tmp/discover-desktop.png' });
    assert.equal(await fingerprint(), original);
    execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
    console.log('Upgraded, rolled back, disabled, reinstalled and restored the view without a host update');
} catch (error) {
    if (page) {
        console.error(
            await page
                .locator('body')
                .innerText({ timeout: 2500 })
                .catch(() => ''),
        );
        console.error(
            (
                await page
                    .frames()
                    .find(f => f.url().startsWith('dory-app:'))
                    ?.locator('body')
                    .innerText({ timeout: 2500 })
                    .catch(() => '')
            )?.slice(0, 1800),
        );
        await page.screenshot({ path: '.tmp/discover-error.png' }).catch(() => {});
    }
    throw error;
} finally {
    if (app) {
        await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
        await app.close();
    }
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    const after = createHash('sha256')
        .update(await readFile(filename))
        .digest('hex');
    await rm(directory, { recursive: true, force: true });
    assert.equal(before, after);
}
