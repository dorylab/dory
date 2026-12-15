import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID, sign } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { rm, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright';

// Exercise the stock desktop preload and App Center. Only release files and the native
// directory chooser are fixtures. No IPC/session or driver APIs are replaced.
const [dir, appPath, option] = process.argv.slice(2);
assert.ok(dir, 'Provide the independently built Studio checkout');
const bundle = appPath && realpathSync(appPath);
function verifyBundle() {
    assert.ok(!bundle.includes('/Applications/'), 'Use a disposable signed app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
    const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
    assert.equal(signature.status, 0);
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
    return createHash('sha256')
        .update(readFileSync(path.join(bundle, 'Contents/MacOS/Dory')))
        .update(readFileSync(path.join(bundle, 'Contents/Resources/app.asar')))
        .digest('hex');
}
const fingerprint = bundle && verifyBundle();
function contents(root) {
    const hash = createHash('sha256');
    for (const filename of readdirSync(root, { recursive: true }).sort()) {
        const file = path.join(root, filename);
        if (statSync(file).isFile()) hash.update(filename).update(readFileSync(file));
    }
    return hash.digest('hex');
}
const studio = path.resolve(dir);
const id = 'com.dory.app.test.' + randomUUID();
const scheme = 'dory-test-' + randomUUID();
const out = path.resolve('.tmp', 'workspace-test');
await mkdir(out, { recursive: true });
const privateKey = readFileSync('.tmp/p0-ed25519.pem', 'utf8');
const catalogUrl = 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog.json';
const directory = path.join(studio, '.tmp', 'fixtures', 'A');
const dataBefore = contents(directory);
let profile;
let app, page;
async function feed(version, mode = 'full', revision = 1) {
    const root = path.join(studio, 'dist', version, mode);
    const entry = JSON.parse(readFileSync(path.join(root, 'entry.json'), 'utf8'));
    const raw = JSON.stringify({ schemaVersion: 1, revision, apps: [entry] });
    const signature = sign(null, Buffer.from(raw), privateKey).toString('base64');
    const file = path.join(
        root,
        readdirSync(root).find(file => file.endsWith('.doryapp')),
    );
    await app.evaluate(
        ({ protocol, dialog }, { raw, signature, catalogUrl, file, url, directory, screenshot, image }) => {
            const fs = process.getBuiltinModule('node:fs');
            if (protocol.isProtocolHandled('https')) protocol.unhandle('https');
            protocol.handle('https', request => {
                if (request.url === catalogUrl) return new Response(raw);
                if (request.url === catalogUrl + '.sig') return new Response(signature);
                if (request.url === screenshot) return new Response(fs.readFileSync(image), { headers: { 'Content-Type': 'image/png' } });
                if (request.url === url) return new Response(fs.readFileSync(file));
                return new Response(null, { status: 404 });
            });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
        },
        { raw, signature, catalogUrl, file, url: entry.url, directory, screenshot: entry.screenshot, image: path.join(root, 'studio.png') },
    );
    return entry;
}
async function start() {
    app = await _electron.launch({
        ...(bundle ? { executablePath: path.join(bundle, 'Contents/MacOS/Dory') } : { args: [path.resolve('apps/electron/dist-electron/main.js')] }),
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            LANG: 'en_US.UTF-8',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
            ...(bundle ? {} : { ELECTRON_START_URL: 'http://127.0.0.1:3518' }),
        },
        timeout: 90000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    if (bundle) {
        const status = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, electron: process.versions.electron, version: app.getVersion() }));
        assert.equal(status.packaged, true);
        const pkg = JSON.parse(readFileSync('apps/electron/package.json', 'utf8'));
        assert.equal(status.electron, pkg.devDependencies.electron);
        assert.equal(status.version, pkg.version);
        console.log('Verified signed desktop', status);
    }
    app.on('console', msg => {
        if (msg.type() === 'error') console.log('Main error', msg.text().slice(0, 240));
    });
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => console.log('Page error', error.message.slice(0, 250)));
    page.on('console', msg => {
        if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) console.log('page:', msg.text().slice(0, 215));
    });
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
}
async function stop() {
    if (!app) return;
    await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
    await app.close();
    app = null;
}
async function body() {
    return await page
        .locator('body')
        .innerText({ timeout: 3000 })
        .catch(() => 'no document');
}
async function run() {
    await start();

    await page.getByTestId('guest-sign-in').click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(?:connections|work)$/, { timeout: 60000 });
    const entry = await feed('0.1.3');
    const root = new URL('/' + new URL(page.url()).pathname.split('/')[1] + '/', page.url());
    await page.goto(new URL('apps', root).href);
    if (bundle) assert.equal(await page.evaluate(async () => (await fetch('/api/desktop/app-context')).status), 404);
    const list = await page.evaluate(() => window.doryApps.list());
    console.log('initial snapshot', list.platform, list.installed.length);
    const install = page.getByRole('button', { name: /^(Install|安装)$/ });
    await install.waitFor();
    await page.screenshot({ path: path.join(out, 'catalog.png') });
    await install.click();
    await page
        .getByRole('button', { name: /^New Connection$/i })
        .last()
        .click({ timeout: 50000 });
    const form = page.getByRole('dialog');
    await form.locator('#app-connection-name').fill('商品图库');
    await form.locator('#app-connection-directory').click();
    await form.getByRole('button', { name: /^Test/i }).click();
    await form.getByRole('status').waitFor();
    await form.locator('button[type="submit"]').click();
    await page.waitForURL(/\/apps\/datasets$/);
    const connection = await page.evaluate(async () => (await window.doryApps.list()).connections[0]);
    console.log('created connection', connection.id);
    const frame = page.frameLocator('iframe[title="LanceDB Studio"]');
    await frame.locator('[data-studio-ready=true]').waitFor({ timeout: 55000 });
    await frame.getByText('products', { exact: true }).first().click();
    await frame.getByText('Product 001', { exact: true }).first().waitFor();
    console.log('Products loaded');
    await page.screenshot({ path: path.join(out, 'products.png') });
    const click = async name => frame.getByRole('button', { name, exact: true }).click();
    const rows = frame.locator('[data-studio-row]');
    const names = [];
    for (const first of [1, 51, 101]) {
        if (first !== 1) await click('Next page');
        await frame
            .getByText('Product ' + String(first).padStart(3, '0'), { exact: true })
            .first()
            .waitFor();
        names.push(...(await rows.locator('td:nth-child(3)').allTextContents()));
    }
    assert.deepEqual(
        names,
        Array.from({ length: 123 }, (_, i) => 'Product ' + String(i + 1).padStart(3, '0')),
    );
    await click('Previous page');
    await frame.getByText('Product 051', { exact: true }).first().waitFor();
    await click('Previous page');
    await frame.getByText('Product 001', { exact: true }).first().waitFor();
    await click('Gallery');
    await frame.getByText('Product 001', { exact: true }).click();
    await click('Find similar');
    await frame.locator('ol li code').nth(9).waitFor();
    assert.deepEqual(
        await frame.locator('ol li code').allTextContents(),
        Array.from({ length: 10 }, (_, i) => String((i + 1) ** 2)),
    );
    await page.screenshot({ path: path.join(out, 'gallery.png') });
    const isolated = await frame.locator('html').evaluate(() => !window.electron && !window.doryApps && !window.require && !window.process);
    assert.equal(isolated, true);
    console.log('Three pages, 123 products, top 10 and iframe isolation passed');
    if (option === '--preview') {
        console.log('Preview uses fixture A in a temporary profile. Press Enter to finish acceptance and remove this profile.');
        await new Promise(resolve => {
            process.stdin.once('data', resolve);
            app.once('close', resolve);
        });
        process.stdin.pause();
        if (page.isClosed()) {
            app = null;
            return;
        }
        await page.goto(new URL(connection.id + '/apps/datasets', root).href);
        await frame.locator('.gallery').waitFor();
    }
    await click('Open in Explorer');
    const explorer = page.getByTestId('plugin-explorer');
    await explorer.getByText('Product 001', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('table'), 'products');
    await page.screenshot({ path: path.join(out, 'explorer.png') });
    await explorer
        .getByRole('link', { name: /LanceDB Studio/ })
        .first()
        .click();
    await frame.locator('.details').getByText('Product 001', { exact: true }).first().waitFor();
    await click('Versions');
    await frame.getByRole('heading', { name: 'Versions' }).waitFor();
    await frame.locator('tbody tr').nth(1).waitFor();
    assert.equal(await frame.locator('tbody tr').count(), 2);
    await page.screenshot({ path: path.join(out, 'versions.png') });
    await click('Datasets');
    await frame.locator('.gallery').waitFor();
    await page.reload();
    await frame.locator('.gallery').waitFor();
    console.log('Explorer, restored gallery, versions and deep-link refresh passed');
    const target = page.url();
    await page.goto(new URL(connection.id + '/sql-console', root).href);
    await page
        .getByText(/access to this feature/)
        .first()
        .waitFor();
    assert.equal(await page.locator('.monaco-editor').count(), 0);
    await page.goto(new URL('apps', root).href);
    await page.getByTestId('app-' + entry.id).waitFor();
    const listApps = () => page.evaluate(() => window.doryApps.list());
    const manage = async action => page.evaluate(([action, id]) => window.doryApps.manage(action, id), [action, entry.id]);
    const refresh = async (version, mode, revision) => {
        await feed(version, mode, revision);
        await page.evaluate(() => window.doryApps.catalog());
    };
    const active = async () => (await listApps()).installed[0]?.manifest.version;
    const denial = await page.evaluate(async connectionId => {
        const api = window.doryApps;
        const { sessionId } = await api.open(connectionId);
        const call = () => api.call(sessionId, crypto.randomUUID(), { method: 'invoke', params: { method: 'undeclared', args: {} } }).catch(e => e.message);
        const unlisted = await call();
        await api.close(sessionId);
        return [unlisted, await call()];
    }, connection.id);
    assert.match(denial[0], /FORBIDDEN/);
    assert.match(denial[1], /SESSION_CLOSED/);
    console.log('SQL route, undeclared method and closed session denied');
    await refresh('0.1.4', 'full', 2);
    await manage('update');
    assert.equal(await active(), '0.1.4');
    await manage('rollback');
    assert.equal(await active(), '0.1.3');
    await manage('disable');
    assert.equal((await listApps()).installed[0].enabled, false);
    await manage('enable');
    await manage('uninstall');
    assert.equal((await listApps()).installed.length, 0);
    assert.deepEqual((await listApps()).connections[0], connection);
    await refresh('0.1.5', 'composed', 3);
    await manage('install');
    assert.equal(await active(), '0.1.5');
    await page.goto(target);
    await frame.locator('.gallery').waitFor();
    assert.equal(await frame.locator('nav').count(), 0);
    await page.getByText('Versions', { exact: true }).first().click();
    await frame.getByRole('heading', { name: 'Versions' }).waitFor();
    await frame.locator('tbody tr').nth(1).waitFor();
    await page.screenshot({ path: path.join(out, 'composed.png') });
    console.log('Update, rollback, disable, reinstall, composed mode and preserved connection passed');
    await stop();
    await start();
    await app.evaluate(({ protocol }) => protocol.handle('https', () => new Response(null, { status: 503 })));
    await page.waitForURL(url => url.pathname.startsWith(root.pathname), { timeout: 60000 });
    await page.goto(new URL(new URL(target).pathname, page.url()).href);
    await page.frameLocator('iframe[title="LanceDB Studio"]').locator('.gallery').waitFor({ timeout: 45000 });
    assert.deepEqual((await listApps()).connections[0], connection);
    assert.equal(await active(), '0.1.5');
    await stop();
    assert.equal(contents(directory), dataBefore);
    if (bundle) assert.equal(verifyBundle(), fingerprint);
    console.log('Restart with offline catalog, unchanged database files and host signature passed', fingerprint);
}

try {
    await run();
} catch (error) {
    if (page) {
        console.log((await body()).slice(-970));
        await page.screenshot({ path: path.join(out, 'failure.png'), timeout: 4000 }).catch(() => {});
        console.log('url', page.url());
        for (const f of page.frames().slice(1))
            console.log(
                'frame',
                f.url(),
                (
                    await f
                        .locator('body')
                        .innerText({ timeout: 1200 })
                        .catch(() => '')
                ).slice(0, 350),
            );
    }
    throw error;
} finally {
    await stop();
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
}
