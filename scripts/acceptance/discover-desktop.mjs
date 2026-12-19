// Usage: node --import tsx scripts/acceptance/discover-desktop.mjs /path/to/discover apps/electron/dist/mac-arm64/Dory.app rc-v2 /path/to/lancedb-studio
// Both apps load from a single signed catalog. Only HTTPS transport and directory selection are fixtures.
// For a real upgrade append the previous and next signed asset directories. Use --baseline instead of rc-v2 for the previous release alone.
// --development accepts just the previous directory and signs the staged candidate with a temporary key.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cp, writeFile, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';
import { candidate, patchRelease } from './discover-release.mjs';
import { developmentHost } from './development-host.mjs';
import { once } from 'node:events';

const discover = await realpath(process.argv[2]);
const build = process.argv[4];
const studio = await realpath(process.argv[5]);
const fixture = await realpath(path.join(studio, 'fixtures/data'));
const dev = process.argv[3] === '--development';
const [previous, release] = process.argv.slice(6);
const baselineOnly = build === '--baseline';
assert(!baselineOnly || previous, 'Pass the signed baseline assets');
assert(!previous || baselineOnly || dev || release, 'A packaged release requires both signed catalogs');
const keys = dev ? generateKeyPairSync('ed25519') : undefined;
const signingKey = keys?.privateKey ?? (previous ? undefined : await readFile('.tmp/p0-ed25519.pem'));
const studioId = 'dory.lancedb-studio';
const logId = 'dory.discover';
const bundle = dev ? path.resolve('apps/electron/dist-electron') : await realpath(process.argv[3]);
assert(!bundle.includes('/Applications/'));
const fingerprint = async () =>
    dev
        ? createHash('sha256')
              .update(await readFile(path.join(bundle, 'main.js')))
              .digest('hex')
        : createHash('sha256')
              .update(await readFile(path.join(bundle, 'Contents/MacOS/Dory')))
              .update(await readFile(path.join(bundle, 'Contents/Resources/app.asar')))
              .digest('hex');
const original = await fingerprint();
if (!dev) {
    execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
    const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
}

// Keep the original catalog bytes and signatures intact. A packaged host must
// authenticate both releases using its own embedded public key.
async function published(root) {
    const indexes = {};
    for (const name of ['catalog.json', 'catalog-media.json']) {
        indexes[name] = await readFile(path.join(root, name), 'utf8');
        indexes[name + '.sig'] = dev ? sign(null, Buffer.from(indexes[name]), signingKey).toString('base64') : await readFile(path.join(root, name + '.sig'), 'utf8');
    }
    const catalog = JSON.parse(indexes['catalog.json']);
    const media = JSON.parse(indexes['catalog-media.json']);
    assert.equal(catalog.revision, media.revision);
    const files = {};
    const desktop = app => app.platform === 'darwin' && app.arch === 'arm64';
    const assets = catalog.apps.filter(desktop);
    const entry = assets.find(item => item.id === logId);
    assert.ok(entry);
    for (const item of assets) {
        const images = media.apps.find(row => row.id === item.id && row.sha256 === item.sha256);
        for (const url of [item.url, item.screenshot, ...(images?.screenshots ?? [])].filter(Boolean)) {
            files[url] = path.resolve(root, path.basename(new URL(url).pathname));
        }
    }
    assert.equal(
        createHash('sha256')
            .update(await readFile(files[entry.url]))
            .digest('hex'),
        entry.sha256,
    );
    return { entry, files, indexes, revision: catalog.revision, studio: assets.find(item => item.id === studioId) };
}

const logs = previous ? await published(previous) : await candidate(discover, logId, path.join(discover, 'dist', build), 'arm64', 'darwin');
const gallery = previous
    ? { entry: logs.studio, project: studio, file: logs.files[logs.studio.url], screenshot: logs.files[logs.studio.screenshot] }
    : await candidate(studio, studioId, path.join(studio, 'dist', build, 'darwin-arm64'), 'arm64', 'darwin');
const upgrade = previous && !baselineOnly ? await candidate(discover, logId, path.join(discover, 'dist', build), 'arm64', 'darwin') : undefined;
const signedUpgrade = release && (await published(release));
if (signedUpgrade) {
    assert.equal(signedUpgrade.entry.sha256, upgrade.entry.sha256);
    assert.ok(signedUpgrade.revision > logs.revision);
    assert.deepEqual(signedUpgrade.studio, gallery.entry);
    // Unchanged Studio assets remain on the original release.
    for (const url of Object.keys(signedUpgrade.files)) if (logs.files[url]) signedUpgrade.files[url] = logs.files[url];
}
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
let app, page, profile, web;
async function serve(first, second, revision) {
    if (first.indexes) {
        await routeCatalog(first.indexes, first.files);
        return first.entry.version;
    }
    const apps = [first.entry, second.entry];
    const files = {},
        media = [];
    for (const { entry, project, file, screenshot } of [first, second]) {
        files[entry.url] = file;
        files[entry.screenshot] = screenshot;
        const icon = await readFile(path.join(project, 'assets/icon.png'), 'base64');
        media.push({ id: entry.id, sha256: entry.sha256, icon, screenshots: [entry.screenshot] });
    }
    const indexes = {};
    for (const [name, items] of [
        ['catalog.json', apps],
        ['catalog-media.json', media],
    ]) {
        const body = JSON.stringify({ schemaVersion: 2, revision, apps: items });
        indexes[name] = body;
        indexes[name + '.sig'] = sign(null, Buffer.from(body), signingKey).toString('base64');
    }
    await routeCatalog(indexes, files);
    return first.entry.version;
}
async function routeCatalog(indexes, files) {
    await app.evaluate(
        ({ protocol, dialog }, { indexes, files, fixture }) => {
            if (protocol.isProtocolHandled('https')) protocol.unhandle('https');
            protocol.handle('https', request => {
                const name = new URL(request.url).pathname.split('/').pop();
                if (Object.hasOwn(indexes, name)) return new Response(indexes[name]);
                if (!Object.hasOwn(files, request.url)) return new Response(null, { status: 404 });
                const type = name.endsWith('.png') ? 'image/png' : 'application/octet-stream';
                return new Response(process.getBuiltinModule('node:fs').readFileSync(files[request.url]), { headers: { 'Content-Type': type } });
            });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
        },
        { indexes, files, fixture },
    );
}
async function exercise() {
    if (dev) {
        await cp(bundle, path.join(directory, 'dist-electron'), { recursive: true });
        await cp('apps/electron/package.json', path.join(directory, 'package.json'));
        await writeFile(
            path.join(directory, 'dist-electron/main/apps/trust.json'),
            JSON.stringify({ url: 'https://example.invalid/catalog.json', publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }) }),
        );
    }
    app = await _electron.launch({
        ...(dev ? { args: [path.join(directory, 'dist-electron/main.js')] } : { executablePath: path.join(bundle, 'Contents/MacOS/Dory') }),
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            LANG: 'en_US.UTF-8',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
            ...(dev ? await developmentHost(directory, child => (web = child)) : {}),
        },
        timeout: 90000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), !dev);
    const hostVersion = dev ? JSON.parse(await readFile('apps/electron/package.json', 'utf8')).version : await app.evaluate(({ app }) => app.getVersion());
    console.log('Isolated Desktop host', hostVersion, dev ? 'development' : 'signed');
    await app.evaluate(({ app, BrowserWindow }) => {
        function hide(window) {
            window.webContents.setBackgroundThrottling(false);
            window.on('show', () => window.hide());
            window.hide();
        }
        app.setActivationPolicy('prohibited');
        app.on('browser-window-created', (_event, window) => hide(window));
        BrowserWindow.getAllWindows().forEach(hide);
    });
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(25000);
    page.on('pageerror', error => console.warn(error.message.slice(0, 160)));
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    const initial = await serve(logs, gallery, 1);
    const signIn = page.getByTestId('start-local-workspace').or(page.getByTestId('guest-sign-in')).first();
    await signIn.click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(connections|work)$/, { timeout: dev ? 150000 : 60000 });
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
    const status = async (id = 'dory.discover') =>
        await page.evaluate(async id => {
            const app = (await window.doryApps.list()).installed.find(v => v.manifest.id === id);
            return app?.enabled ? app.manifest.version : app ? 'disabled' : 'missing';
        }, id);
    const manage = async (action, expected, appId = 'dory.discover') => {
        await page.evaluate(([action, id]) => window.doryApps.manage(action, id), [action, appId]);
        await expect.poll(() => status(appId), { timeout: 40000 }).toBe(expected);
    };
    const url = new URL(connectionId + '/apps/dory.discover/discover', root);
    const link = page.locator('a[href="' + url.pathname + '"]');
    await store();
    const approve = () => page.getByRole('alertdialog').getByRole('button', { name: 'Install', exact: true }).click();
    await card.getByRole('button', { name: 'Install', exact: true }).click();
    await approve();
    await expect.poll(() => status(), { timeout: 40000 }).toBe(initial);
    await page
        .getByTestId('app-' + studioId)
        .getByRole('button', { name: 'Install', exact: true })
        .click();
    await approve();
    await expect.poll(() => status(studioId), { timeout: 60000 }).toBe(gallery.entry.version);
    const studioConnection = await page.evaluate(async appId => {
        const { handle } = await window.doryApps.chooseDirectory();
        return window.doryApps.saveConnection({ appId, handle, name: 'Gallery' });
    }, studioId);
    await page.goto(new URL(studioConnection.id + '/apps/datasets', root).href);
    await expect(page.frameLocator('iframe[title="LanceDB Studio"]').getByRole('button', { name: 'products', exact: true })).toBeVisible({ timeout: 30000 });
    await expect(link).toHaveCount(0);
    console.log('Installed and opened Studio alongside', logs.entry.name, 'from one signed catalog');
    await store();
    if (hostVersion === '0.40.0') {
        await expect(card.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    } else {
        await expect(card).toHaveAttribute('data-installed', 'true');
        await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
        await expect(card).not.toContainText('Connection App');
        await expect(card.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);
    }
    await card.getByTestId('app-details-dory.discover').click();
    await page.getByTestId('app-detail').getByRole('button', { name: 'Open', exact: true }).click();
    const selector = page.getByRole('dialog', { name: 'Open ' + logs.entry.name });
    await selector.getByRole('combobox', { name: 'Connection' }).click();
    await expect(page.getByRole('option', { name: /Gallery/ })).toHaveCount(0);
    await page.getByRole('option', { name: /OTel/ }).click();
    await selector.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForURL(url.href);
    await expect(link.first()).toBeVisible();
    const frame = page.frameLocator('iframe[title="' + logs.entry.name + '"]');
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
    if (previous) {
        await button('Newest first').click();
        await button('Add column', frame.locator('.field').filter({ has: frame.getByText('message', { exact: true }) })).click();
        const open = () => page.evaluate(id => window.doryApps.openExtension(id, 'dory.discover', 'discover'), connectionId);
        const call = (sessionId, method, params = {}) =>
            page.evaluate(({ sessionId, method, params }) => window.doryApps.connectionCall(sessionId, crypto.randomUUID(), { method, params }), { sessionId, method, params });
        const current = await open();
        const [view] = await call(current.sessionId, 'listViews');
        assert.equal(view.name, 'Gateway');
        const state = session => call(session.sessionId, 'getViewState', { viewId: view.id });
        await expect.poll(async () => (await state(current)).columns).toEqual([['message']]);
        const saved = await state(current);
        assert.equal(saved.order, 'asc');
        assert.equal(saved.keyword, 'timeout');
        assert.deepEqual(saved.filters, [{ field: ['attributes', 'http.route'], op: 'eq', value: '/api/orders' }]);
        const verify = async (session, entry) => {
            assert.equal(session.manifest.name, entry.name);
            assert.equal(session.manifest.version, entry.version);
            assert.equal(session.manifest.workspace.defaultView, 'discover');
            assert.deepEqual(session.capabilities.toSorted(), logs.entry.permissions.toSorted());
            assert.deepEqual(session.methods, []);
            assert.deepEqual(await call(session.sessionId, 'listViews'), [view]);
            assert.equal((await call(session.sessionId, 'getViewState')).lastViewId, view.id);
            await assert.rejects(call(session.sessionId, 'query', { viewId: randomUUID(), from: 0, to: 100 }), /CONFLICT/);
            const restored = await state(session);
            for (const key of ['keyword', 'filters', 'columns', 'range', 'order', 'widths', 'version']) assert.deepEqual(restored[key], saved[key]);
            await expect(link.first()).toHaveText(entry.name, { timeout: 30000 });
            const content = page.frameLocator('iframe[title="' + entry.name + '"]');
            await expect(content.getByPlaceholder('Search log messages…')).toHaveValue(saved.keyword, { timeout: 30000 });
            assert(await content.locator('body').evaluate(() => !window.doryApps && !window.doryAppDev && !window.electron));
            await expect(content.locator('.chip').first()).toContainText('["http.route"]');
            await expect(content.locator('.histogram strong').first()).toHaveText('1,000 events', { timeout: 30000 });
            await expect(content.locator('.records-table tbody tr')).toHaveCount(100, { timeout: 30000 });
            await expect(content.locator('.records-table th')).toContainText('message');
            await expect(content.locator('.records-table mark').first()).toHaveText('timeout');
            await expect(button('Oldest first', content)).toBeVisible();
            return content;
        };
        await verify(current, logs.entry);
        console.log('Verified baseline', logs.entry.name, initial, 'including permissions, selected column, sort order and literal dotted key');
        if (baselineOnly) return;

        assert.equal(upgrade.entry.name, 'Log Viewer');
        assert.deepEqual(upgrade.entry.permissions.toSorted(), logs.entry.permissions.toSorted());
        assert.deepEqual(upgrade.entry.target, logs.entry.target);
        const change = async (entry, action) => {
            await store();
            // A page navigation also ends sessions. Open this one on the
            // management page so only the update or rollback can revoke it.
            const old = await open();
            assert.equal((await call(old.sessionId, 'listViews'))[0].id, view.id);
            if (action === 'Update') {
                await button('Update · v' + entry.version, card).click();
            } else {
                await button('More actions', card).click();
                await page.getByRole('menuitem', { name: action + ' · v' + entry.version }).click();
            }
            await button(action, page.getByRole('alertdialog')).click();
            await expect.poll(() => status(), { timeout: 40000 }).toBe(entry.version);
            await expect(card.getByTestId('app-details-dory.discover')).toHaveText(entry.name);
            await assert.rejects(call(old.sessionId, 'listViews'), /SESSION_CLOSED/);
            assert.equal(await status(studioId), gallery.entry.version);
            await page.goto(url.href);
            const session = await open();
            const content = await verify(session, entry);
            console.log(action, entry.name, entry.version, 'preserved view and private state and revoked the old session');
            return { session, content };
        };
        await serve(signedUpgrade ?? upgrade, gallery, logs.revision + 1);
        await page.evaluate(() => window.doryApps.catalog());
        const media = await page.evaluate(async id => (await window.doryApps.catalogMedia()).find(item => item.id === id), logId);
        assert.equal(media?.sha256, upgrade.entry.sha256);
        assert.ok(media.screenshots.length > 0);
        const { session, content } = await change(upgrade.entry, 'Update');
        const query = content.getByPlaceholder('Search log messages…');
        const total = content.locator('.histogram strong').first();
        for (const [keyword, expected] of [
            ['request', '9,000 events'],
            ['timeout', '1,000 events'],
        ]) {
            await query.fill(keyword);
            await query.press('Enter');
            await expect(total).toHaveText(expected, { timeout: 30000 });
        }
        await button('Filter by level · ERROR', content).click();
        await expect(content.locator('.chip')).toHaveCount(2);
        await button('Clear level filter · ERROR', content).click();
        await button('Wrap lines', content).click();
        await expect.poll(async () => (await state(session)).wrapLines).toBe(true);
        await page.reload();
        await verify(await open(), upgrade.entry);
        await expect(button('Wrap lines', content)).toHaveAttribute('aria-pressed', 'true');
        await page.screenshot({ path: '.tmp/log-viewer-desktop-' + hostVersion + '.png' });
        await change(logs.entry, 'Restore previous version');
        assert(!executed);
        return;
    }
    await store();
    const newLogs = await patchRelease(directory, logs);
    const newGallery = await patchRelease(directory, gallery);
    const stage = async version => {
        const next = await serve(newLogs, version === gallery.entry.version ? gallery : newGallery, version === gallery.entry.version ? 2 : 3);
        await page.evaluate(() => window.doryApps.catalog());
        return next;
    };
    const { sessionId: studioSession } = await page.evaluate(connectionId => window.doryApps.open(connectionId), studioConnection.id);
    const next = await stage(gallery.entry.version);
    await manage('update', next);
    await manage('rollback', initial);
    assert.equal(await status(studioId), gallery.entry.version);
    assert.ok(
        await page.evaluate(async sessionId => {
            const tables = await window.doryApps.call(sessionId, crypto.randomUUID(), { method: 'listTables', params: {} });
            await window.doryApps.close(sessionId);
            return tables.includes('products');
        }, studioSession),
    );
    const { sessionId: logSession } = await page.evaluate(id => window.doryApps.openExtension(id, 'dory.discover', 'discover'), connectionId);
    await stage(newGallery.entry.version);
    await manage('update', newGallery.entry.version, studioId);
    assert.equal(await status(), initial);
    assert.equal(
        await page.evaluate(async sessionId => {
            const views = await window.doryApps.connectionCall(sessionId, crypto.randomUUID(), { method: 'listViews', params: {} });
            await window.doryApps.close(sessionId);
            return views[0].name;
        }, logSession),
        'Gateway',
    );
    console.log('Each app maintained a live session across the other app’s update');
    await manage('disable', 'disabled');
    await page.goto(url.href);
    await expect(page.getByRole('alert').getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 15000 });
    await expect(link).toHaveCount(0);
    await expect(page.locator('iframe[title="' + logs.entry.name + '"]')).toHaveCount(0);
    await store();
    await manage('uninstall', 'missing');
    await manage('install', next);
    assert.equal(await status(studioId), newGallery.entry.version);
    await page.goto(url.href);
    await expect(search).toHaveValue('timeout', { timeout: 20000 });
    await expect(frame.locator('.log').first()).toBeVisible();
    await expect(count).toHaveText('1,000 events', { timeout: 15000 });
    console.log('Upgraded, rolled back, disabled, reinstalled and restored the view without a host update');
}
try {
    await exercise();
    await page.screenshot({ path: '.tmp/discover-desktop.png' });
    assert.equal(await fingerprint(), original);
    if (!dev) execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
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
    if (web && web.exitCode === null) {
        const stopped = once(web, 'exit');
        web.kill('SIGTERM');
        await stopped;
    }
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    const after = createHash('sha256')
        .update(await readFile(filename))
        .digest('hex');
    await rm(directory, { recursive: true, force: true });
    assert.equal(before, after);
}
