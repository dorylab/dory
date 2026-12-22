import { exerciseWorkbench } from './databend-workbench.mjs';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect as assertions } from '@playwright/test';
import { _electron } from 'playwright';
import { catalogSchema } from '@getdory/app-protocol';
import { developmentHost } from './development-host.mjs';
import { startTransportFixture } from '../../packages/app-host/tests/fixtures/network.mjs';
import { startDatabendFixture } from './databend-http-fixture.mjs';

// Build Electron and the Darwin app first. All host state lives in a disposable profile.
// Run with the release directory and --fixture, or supply a local Databend via
// DATABEND_TEST_ENDPOINT, DATABEND_TEST_USER and DATABEND_TEST_PASSWORD.
const expect = assertions.configure({ timeout: 60000 });
const base = path.resolve('.tmp');
const [directory, mode] = process.argv.slice(2);
assert.ok(directory && (!mode || mode === '--fixture' || mode === '--transport'), 'Provide a release directory and optionally --fixture or --transport');
const release = path.resolve(directory);
const fixture = mode ? await startDatabendFixture() : undefined;
const transport = mode === '--transport' ? await startTransportFixture(fixture.handler) : undefined;
const endpoint = transport ? 'https://127.0.0.1:' + transport.mutualPort : (fixture?.endpoint ?? process.env.DATABEND_TEST_ENDPOINT);
assert.ok(endpoint && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname));
const username = fixture?.username ?? process.env.DATABEND_TEST_USER;
const password = fixture?.password ?? process.env.DATABEND_TEST_PASSWORD;
assert.ok(username && password !== undefined);
await mkdir(base, { recursive: true });
const scratch = await mkdtemp(path.join(base, 'databend-host-'));
const screenshots = path.join(base, fixture ? 'databend-desktop-fixture' : 'databend-desktop');
await mkdir(screenshots, { recursive: true });
const profileId = 'com.dory.databend.test.' + randomUUID();
const scheme = 'dory-databend-test-' + randomUUID();
const catalogUrl = 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const env = process.env;
let child, app, page, profile;
try {
    await cp('apps/electron/dist-electron', path.join(scratch, 'dist-electron'), { recursive: true });
    await cp('apps/electron/package.json', path.join(scratch, 'package.json'));
    await writeFile(path.join(scratch, 'dist-electron/main/apps/trust.json'), JSON.stringify({ url: catalogUrl, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }));
    const development = await developmentHost(scratch, process => (child = process), { timeout: 180000 });
    app = await _electron.launch({
        args: [path.join(scratch, 'dist-electron/main.js')],
        timeout: 90000,
        env: {
            HOME: env.HOME,
            TMPDIR: env.TMPDIR,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            LANG: 'en_US.UTF-8',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: profileId,
            DORY_PROTOCOL_SCHEME: scheme,
            ...development,
        },
    });
    app.process().once('exit', (code, signal) => console.log('Desktop process exited', code, signal));
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), profileId);
    page = await app.firstWindow();
    page.setDefaultTimeout(120000);
    page.setDefaultNavigationTimeout(300000);
    await page.route('**/api/auth/sign-in/anonymous', route =>
        route.continue({
            headers: { ...route.request().headers(), 'x-dory-offline': '1' },
        }),
    );
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.getByTestId('start-local-workspace').or(page.getByTestId('guest-sign-in')).click({ timeout: 90000 });
    await page.waitForURL(/\/[^/]+\/(?:connections|work)$/, { timeout: 360000, waitUntil: 'commit' });
    const root = new URL('/' + new URL(page.url()).pathname.split('/')[1] + '/', page.url());
    // The bridge's short production deadline assumes precompiled API routes.
    await page.unroute('**/api/auth/sign-in/anonymous');
    await page.evaluate(() => Promise.all(['/api/desktop/app-context', '/api/organization/access'].map(url => fetch(url).then(response => response.body?.cancel()))));
    console.log('Signed in to the isolated Desktop profile');
    const catalogFile = path.join(release, 'catalog-entry.json');
    await expect
        .poll(
            () =>
                access(catalogFile).then(
                    () => true,
                    () => false,
                ),
            { timeout: 360000 },
        )
        .toBe(true);
    const catalog = catalogSchema.parse(JSON.parse(await readFile(catalogFile, 'utf8')));
    const entry = catalog.apps.find(e => e.id === 'dory.databend-studio' && e.arch === process.arch && e.platform === process.platform);
    assert.ok(entry);
    const nameOnDisk = path.basename(new URL(entry.url).pathname);
    const file = path.join(scratch, nameOnDisk);
    await cp(path.join(release, nameOnDisk), file);
    assert.equal(
        createHash('sha256')
            .update(await readFile(file))
            .digest('hex'),
        entry.sha256,
    );
    const bytes = JSON.stringify({ schemaVersion: 2, revision: 1, apps: [entry] });
    await app.evaluate(
        ({ app, protocol }, { bytes, signature, catalogUrl, url, file, exercisePicker }) => {
            let attempt = 0;
            protocol.handle('https', request => {
                if (request.url === catalogUrl) return new Response(bytes);
                if (request.url === catalogUrl + '.sig') return new Response(signature);
                if (request.url === url) {
                    const serve = () => new Response(process.getBuiltinModule('node:fs').readFileSync(file));
                    if (exercisePicker && ++attempt === 1) return new Response(null, { status: 503 });
                    if (exercisePicker && attempt === 2) return new Promise(resolve => app.once('test:resume-download', () => resolve(serve())));
                    return serve();
                }
                return new Response(null, { status: 404 });
            });
        },
        { bytes, signature: sign(null, Buffer.from(bytes), privateKey).toString('base64'), catalogUrl, url: entry.url, file, exercisePicker: Boolean(fixture) },
    );
    const form = page.getByTestId('connection-dialog');
    const openPicker = async () => {
        await page.goto(new URL('connections', root).href, { waitUntil: 'commit' });
        await page.getByTestId('add-connection').click();
    };
    if (fixture) {
        await openPicker();
        const card = form.getByTestId('app-' + entry.id);
        const install = card.getByRole('button', { name: 'Install', exact: true });
        const search = form.getByRole('searchbox');
        await search.fill('Databend Studio');
        await install.click();
        await expect(card.getByRole('alert')).toBeVisible();
        await expect(search).toHaveValue('Databend Studio');
        await card.getByRole('button', { name: 'Retry', exact: true }).click();
        await expect(form.getByTestId('app-progress-' + entry.id)).toBeVisible();
        await search.clear();
        await form.getByRole('button', { name: 'SQLite', exact: true }).click();
        await expect.poll(() => app.evaluate(({ app }) => app.listenerCount('test:resume-download'))).toBe(1);
        await app.evaluate(({ app }) => app.emit('test:resume-download'));
        await expect.poll(() => page.evaluate(async () => (await window.doryApps.list()).jobs?.length)).toBe(0);
        await expect(form.getByTestId('change-database')).toContainText('SQLite');
        await form.getByTestId('change-database').click();
        await expect(form.getByRole('button', { name: 'Databend', exact: true })).toBeVisible({ timeout: 10000 });
        await form.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.evaluate(id => window.doryApps.manage('uninstall', id), entry.id);
        await openPicker();
        await install.click();
        const installed = form.getByTestId('database-app:' + entry.id);
        await expect(installed).toBeVisible();
        await expect(form.getByTestId('change-database')).toBeHidden();
        await installed.click();
        await expect(form.getByTestId('change-database')).toContainText('Databend');
        console.log('Picker failure, retry, switching during download and explicit selection after install passed');
    } else {
        await page.goto(new URL('apps', root).href, { waitUntil: 'commit' });
        const card = page.getByTestId('app-' + entry.id);
        await card.getByRole('button', { name: 'Install', exact: true }).click();
        await expect(card).toHaveAttribute('data-installed', 'true', { timeout: 60000 });
        await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
        await openPicker();
        await form.getByRole('button', { name: 'Databend', exact: true }).click();
    }
    async function configureNetwork() {
        if (!transport) return;
        const section = name => form.getByRole('button', { name, exact: true }).click();
        await section('SSH Tunnel');
        await form.getByRole('switch').click();
        await form.getByLabel('SSH Host', { exact: true }).fill(transport.ssh.sshHost);
        await form.getByLabel('SSH Port').fill(transport.ssh.sshPort);
        await form.getByLabel('SSH User').fill(transport.ssh.sshUsername);
        await form.getByLabel('SSH Password').fill(transport.bastionPassword);
        await form.getByLabel('SSH host key fingerprint').fill(transport.ssh.sshFingerprint);
        await section('TLS/SSL');
        await form.getByLabel('TLS mode').click();
        await page.getByRole('option', { name: 'Mutual TLS' }).click();
        await page.screenshot({ path: path.join(screenshots, 'tls.png'), animations: 'disabled' });
        await form.getByLabel('CA certificate', { exact: true }).fill(transport.ca);
        await form.getByLabel('Client certificate', { exact: true }).fill(transport.clientCertificate);
        await form.getByLabel('Client private key', { exact: true }).fill(transport.clientKey);
        await section('General');
    }
    const name = form.getByPlaceholder('Give your data source a friendly name');
    await name.fill('Databend acceptance');
    await form.getByLabel('Endpoint URL').fill(endpoint);
    await form.getByLabel('Username').fill(username);
    await form.getByLabel('Password').fill(password);
    await form.getByLabel('Database').fill('default');
    await configureNetwork();
    await form.getByTestId('test-connection').click();
    await expect(form.getByRole('status')).toContainText('Data source test succeeded', { timeout: 60000 });
    await page.screenshot({ path: path.join(screenshots, 'connection.png'), animations: 'disabled', mask: [form.getByLabel('Password')] });
    await form.getByTestId('save-connection').click();
    let checkStudio = !fixture && process.env.DORY_TEST_STUDIO_WRITES === '1';
    const explorerHome = async () => {
        await page.waitForURL(url => url.pathname.endsWith('/apps/overview'), { timeout: 180000, waitUntil: 'commit' });
        const studio = page.frameLocator('iframe[title="Databend Studio"]');
        await expect(studio.getByRole('heading', { name: 'Overview' })).toBeVisible();
        await expect(studio.getByRole('button', { name: /Stage/ })).toBeVisible();
        await expect(studio.getByRole('button', { name: /Time Travel/ })).toBeVisible();
        if (fixture) {
            await studio.getByRole('button', { name: 'Connection details' }).click();
            await expect(studio.getByText('fixture_role', { exact: true })).toBeVisible();
        }
        if (checkStudio) {
            await exerciseWorkbench(page);
            checkStudio = false;
        }
        await studio.getByRole('button', { name: /Explorer/ }).click();
        await page.waitForURL(url => url.pathname.endsWith('/explorer'), { timeout: 180000, waitUntil: 'commit' });
        await expect(page.getByRole('link', { name: 'Explorer', exact: true }).first()).toBeVisible();
        await expect(page.getByRole('link', { name: 'Databases', exact: true })).toHaveCount(0);
        await expect(page.locator('iframe[title="Databend Studio"]')).toHaveCount(0);
        await expect(page.getByText('information_schema', { exact: true }).first()).toBeVisible();
    };
    await explorerHome();
    if (fixture) {
        await expect(page.getByRole('link', { name: 'acceptance_orders', exact: true })).toBeVisible();
        await expect(page.getByRole('link', { name: 'order_summary', exact: true })).toBeVisible();
    }
    await page.screenshot({ path: path.join(screenshots, 'explorer-home.png'), animations: 'disabled' });
    await page.getByRole('link', { name: 'SQL Console', exact: true }).click();
    await page.waitForURL(url => url.pathname.endsWith('/sql-console'), { waitUntil: 'commit' });
    await expect(page.getByTestId('sql-console-sidebar-surface')).toBeVisible();
    const editor = page.locator('.monaco-editor').first();
    await editor.locator('.view-lines').click();
    await page.keyboard.press('Meta+a');
    await page.keyboard.insertText("SELECT 'databend-ui-pass' AS verified");
    await page.getByTestId('run-query').click();
    await expect(page.getByRole('tab', { name: 'Result 1', exact: true })).toBeVisible({ timeout: 90000 });
    await expect(page.getByTestId('vtable-surface').getByText('databend-ui-pass', { exact: true })).toBeVisible({ timeout: 60000 });
    await page.screenshot({ path: path.join(screenshots, 'sql.png'), animations: 'disabled' });
    const snapshot = await page.evaluate(() => window.doryApps.list());
    const record = snapshot.connections.find(item => item.name === 'Databend acceptance');
    assert.ok(record);
    assert.ok(!JSON.stringify(snapshot).includes(password));
    await page.goto(new URL('connections', root).href, { waitUntil: 'commit' });
    await page
        .locator('[data-connection-id="' + record.id + '"]')
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
    await expect(form.getByLabel('Password')).toHaveValue('');
    await name.fill('Databend edited');
    // Remote API v2 never rehydrates secrets in the connection editor.
    await form.getByLabel('Endpoint URL').fill(endpoint);
    await form.getByLabel('Username').fill(username);
    await form.getByLabel('Password').fill(password);
    await form.getByLabel('Database').fill('default');
    await configureNetwork();
    await form.getByTestId('test-connection').click();
    await expect(form.getByRole('status')).toContainText('Data source test succeeded');
    await page.screenshot({ path: path.join(screenshots, 'edit.png'), animations: 'disabled', mask: [form.getByLabel('Password')] });
    await form.getByTestId('save-connection').click();
    await explorerHome();
    await expect.poll(() => page.evaluate(async id => (await window.doryApps.list()).connections.find(c => c.id === id)?.name, record.id)).toBe('Databend edited');
    await page.getByText('information_schema', { exact: true }).first().click();
    await page.getByRole('link', { name: 'tables', exact: true }).click();
    await page.waitForURL(url => url.pathname.endsWith('/explorer') && url.searchParams.get('database') === 'information_schema' && url.searchParams.get('table') === 'tables', {
        waitUntil: 'commit',
    });
    const browser = page.getByTestId('table-browser-layout');
    const explorer = browser.getByTestId('vtable-surface');
    await expect(explorer.getByText(/table_name/i).first()).toBeVisible();
    if (fixture) {
        await expect(explorer.getByText('acceptance_orders', { exact: true })).toBeVisible();
        await expect(explorer.getByText('order_summary', { exact: true })).toBeVisible();
        await browser.getByText('Structure', { exact: true }).click();
        await expect(browser.getByText('table_name', { exact: true }).first()).toBeVisible();
        fixture.verify();
        if (transport) assert.ok(transport.channels.length >= 4);
    }
    await page.screenshot({ path: path.join(screenshots, 'explorer.png'), animations: 'disabled' });
    console.log(
        transport ? 'SSH and mutual TLS.' : fixture ? 'Loopback HTTP fixture.' : 'Live Databend.',
        'Passed Desktop connection test, create, native Explorer, SQL Console and edit. Screenshots:',
        screenshots,
    );
} catch (error) {
    if (page) {
        console.error(
            (
                await page
                    .locator('body')
                    .innerText({ timeout: 2500 })
                    .catch(() => '')
            ).slice(-1600),
        );
        await page.screenshot({ path: path.join(screenshots, 'failure.png'), timeout: 10000 }).catch(() => {});
    }
    throw error;
} finally {
    await app?.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
    await app?.close().catch(() => {});
    if (child && child.exitCode === null) {
        const exit = once(child, 'close');
        child.kill('SIGTERM');
        await exit;
    }
    if (profile && path.basename(profile) === profileId) await rm(profile, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
    await transport?.close();
    await fixture?.close();
}
