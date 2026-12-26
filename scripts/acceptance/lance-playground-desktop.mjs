// yarn workspace dory compile
// node --import tsx scripts/acceptance/lance-playground-desktop.mjs ../lancedb-studio [release directory]
// Set DORY_TEST_LANCE_SQL_ONLY=1 to exercise native SQL tabs with a disposable versioned fixture.
// Unsigned source build only. A disposable profile, test catalog key, generated
// project and loopback AI fixture keep the user's installed Dory out of this run.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';
import { developmentHost } from './development-host.mjs';
import { candidate } from './discover-release.mjs';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const studio = await realpath(process.argv[2] ?? '../lancedb-studio');
const source = JSON.parse(await readFile(path.join(studio, 'dory.manifest.json'), 'utf8'));
const studioId = 'dory.lancedb-studio';
assert.equal(source.id, studioId);
const release = path.resolve(process.argv[3] ?? path.join(studio, 'dist'));
const sqlOnly = process.env.DORY_TEST_LANCE_SQL_ONLY === '1';
const { fixtureServer } = await import(pathToFileURL(path.join(studio, 'fixtures/retrieval-server.mjs')).href);
const local = fixtureServer();
const calls = { embed: 0, rank: 0 };
local.on('request', req => {
    if (req.url === '/v1/embeddings') calls.embed++;
    if (req.url === '/v1/rerank') calls.rank++;
});
const id = 'com.dory.test.playground.' + randomUUID();
const scheme = 'dory-playground-' + randomUUID();
const keys = generateKeyPairSync('ed25519');
await mkdir('.tmp', { recursive: true });
const base = await mkdtemp(path.resolve('.tmp/lance-test-'));
const webRoot = await mkdtemp(path.resolve('apps/.tmp-lance-test-'));
const project = path.join(base, 'studio');
let app, page, web, cli, profile, root, fixture;

async function copySource(source, destination, skip) {
    // macOS copy-on-write also isolates dependency caches and generated types.
    const names = (await readdir(source)).filter(name => !name.startsWith('.') && !skip.includes(name));
    await mkdir(destination, { recursive: true });
    execFileSync('/bin/cp', ['-cR', ...names.map(name => path.join(source, name)), destination]);
}

async function launch() {
    await copySource('apps/web', webRoot, ['release', 'localdata', 'tsconfig.tsbuildinfo']);
    execFileSync('/bin/cp', ['-cR', 'apps/electron/dist-electron', 'apps/electron/package.json', base]);
    await writeFile(
        path.join(base, 'dist-electron/main/apps/trust.json'),
        JSON.stringify({
            url: 'https://example.invalid/catalog.json',
            publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
        }),
    );
    console.log('Starting an isolated Desktop web runtime');
    const env = await developmentHost(base, child => (web = child), { cwd: webRoot, timeout: 240000 });
    console.log('Starting disposable Electron');
    app = await _electron.launch({
        args: [path.join(base, 'dist-electron/main.js')],
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            LANG: 'en_US.UTF-8',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
            ...env,
        },
        timeout: 150000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), false);
    await app.evaluate(({ app, BrowserWindow }) => {
        function protect(window) {
            window.setFocusable(false);
            window.webContents.setBackgroundThrottling(false);
            window.on('show', () => window.hide());
            window.hide();
        }
        app.setActivationPolicy('prohibited');
        app.on('browser-window-created', (_event, window) => protect(window));
        BrowserWindow.getAllWindows().forEach(protect);
    });
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(70000);
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 150000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    const signIn = page.getByTestId('start-local-workspace').or(page.getByTestId('guest-sign-in')).first();
    await signIn.waitFor({ timeout: 150000 });
    const login = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/api/auth/sign-in/anonymous'), { timeout: 10000 }).catch(() => null);
    await signIn.click();
    if (!(await login) && new URL(page.url()).pathname === '/sign-in') await signIn.click();
    console.log('Waiting for guest workspace');
    await page.waitForURL(/\/[^/]+\/(connections|work)$/, { timeout: 150000 });
    root = new URL('/' + new URL(page.url()).pathname.split('/')[1] + '/', page.url());
    if (sqlOnly) return;
    console.log('Workspace ready. Configuring native AI');
    const status = await page.evaluate(async port => {
        const body = {
            provider: 'openai-compatible',
            model: '',
            baseUrl: 'http://127.0.0.1:' + port + '/v1',
            retrievalModels: [
                { purpose: 'embedding', protocol: 'openai', model: 'crc32-words-64', dimensions: 64, enabled: true, isDefault: true },
                { purpose: 'embedding', protocol: 'openai', model: 'apple-sentence-en-v1', dimensions: 512, enabled: true, isDefault: false },
                { purpose: 'rerank', protocol: 'cohere', model: 'term-overlap', enabled: true, isDefault: true },
            ],
        };
        const response = await fetch('/api/organization/ai-providers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return response.status;
    }, local.address().port);
    assert.equal(status, 200, 'Dory could not create the native retrieval provider');
    console.log('Isolated Desktop guest profile and loopback provider ready');
}

async function develop() {
    console.log('Preparing development package');
    await copySource(studio, project, ['fixtures', 'dist', 'test-results', 'playwright-report', 'coverage']);
    await copySource(path.join(studio, 'fixtures'), path.join(project, 'fixtures'), ['data', 'demo', 'retrieval']);
    execFileSync('/bin/cp', ['-cR', fixture, path.join(project, 'fixtures/data')]);
    const pairing = path.join(base, 'pair');
    await writeFile(path.join(base, 'open'), '#!/bin/sh\numask 077\nprintf %s "$1" > "$TEST_URL_FILE"\n', { mode: 0o700 });
    cli = spawn(process.execPath, ['node_modules/@getdory/app-kit/src/cli.mjs', 'dev', '--desktop'], {
        cwd: project,
        detached: true,
        env: { ...process.env, PATH: base + ':' + process.env.PATH, TEST_URL_FILE: pairing, DORY_DEV_SCHEME: scheme, DORY_DEV_NO_OPEN: '0' },
        stdio: 'ignore',
    });
    await expect.poll(async () => cli.exitCode !== null || !!(await readFile(pairing, 'utf8').catch(() => '')), { timeout: 120000 }).toBe(true);
    assert.equal(cli.exitCode, null, 'App Kit exited before pairing');
    const url = await readFile(pairing, 'utf8');
    assert.equal(new URL(url).protocol, scheme + ':');
    await rm(pairing);
    await app.evaluate(({ app }, value) => app.emit('open-url', { preventDefault() {} }, value), url);
    await page.getByTestId('dev-approve').click({ timeout: 60000 });
    await expect.poll(() => page.evaluate(async () => (await window.doryAppDev.list())[0]?.status), { timeout: 60000 }).toBe('ready');
    const devId = await page.evaluate(async () => (await window.doryAppDev.list())[0].id);
    const target = new URL('apps/dev/' + encodeURIComponent(devId) + '/datasets', root);
    if (new URL(page.url()).pathname !== target.pathname) await page.goto(target.href);
    await page.getByTestId('dev-workspace').waitFor();
    await testRetrieval(page.frameLocator('[data-testid=dev-workspace] iframe'), 'dev');
    await page.getByTestId('dev-stop').click();
    await page.getByTestId('dev-workspace').waitFor({ state: 'detached' });
}

async function install() {
    console.log('Installing isolated catalog package');
    const { entry, file } = await candidate(studio, studioId, release, 'arm64', 'darwin');
    assert(entry.backend.methods.rerankRows);
    const catalog = JSON.stringify({ schemaVersion: 2, revision: 1, apps: [entry] });
    await app.evaluate(
        ({ protocol, dialog }, { catalog, signature, url, file, fixture }) => {
            protocol.handle('https', request => {
                if (request.url === 'https://example.invalid/catalog.json') return new Response(catalog);
                if (request.url === 'https://example.invalid/catalog.json.sig') return new Response(signature);
                if (request.url === url) return new Response(process.getBuiltinModule('node:fs').readFileSync(file), { headers: { 'Content-Type': 'application/octet-stream' } });
                return new Response(null, { status: 404 });
            });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
        },
        { catalog, signature: sign(null, Buffer.from(catalog), keys.privateKey).toString('base64'), url: entry.url, file, fixture },
    );
    await page.goto(new URL('apps', root).href);

    await page.evaluate(async id => {
        await window.doryApps.catalog();
        await window.doryApps.manage('install', id);
    }, studioId);
    await expect
        .poll(() => page.evaluate(async id => (await window.doryApps.list()).installed.some(app => app.enabled && app.manifest.id === id), studioId), { timeout: 150000 })
        .toBe(true);
    const connection = await page.evaluate(async appId => {
        const { handle } = await window.doryApps.chooseDirectory();
        return window.doryApps.saveConnection({ appId, handle, name: 'Playground fixture' });
    }, studioId);
    if (sqlOnly) return testSnapshotConsole(connection.id);
    await page.goto(new URL(connection.id + '/apps/datasets', root).href);
    await testRetrieval(page.frameLocator('iframe[title="LanceDB Studio"]'), 'installed');
}

async function testSnapshotConsole(connectionId) {
    const directSql = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/sql-console/query/stream') directSql.push(request.method());
    });
    const picker = page.getByRole('combobox', { name: /products/ }).first();
    const total = page.locator('[aria-hidden=false] > [data-testid=result-table] [data-cell="0@@total"]').first();
    const checkVersion = async version => {
        await expect(picker).toHaveText('v' + version, { timeout: 30000 });
        await expect.poll(() => new URL(page.url()).searchParams.get('version')).toBe(String(version));
    };
    const execute = async (version, count) => {
        const query = 'SELECT count(*) AS total FROM products /* snapshot ' + version + ' */';
        await page.waitForFunction(() => !!window.__DORY_E2E_MONACO__?.setValue);
        await page.evaluate(sql => window.__DORY_E2E_MONACO__.setValue(sql), query);
        await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__.getValue())).toBe(query);
        await page.getByTestId('run-query').filter({ visible: true }).first().click();
        await expect(total).toHaveText(String(count), { timeout: 30000 });
    };
    await page.goto(new URL(connectionId + '/sql-console?table=products&version=1', root).href);
    await page.getByTestId('sql-editor').locator('.monaco-editor').first().waitFor();
    await checkVersion(1);
    await execute(1, 100);
    await page
        .getByRole('button', { name: /^(New console|Add tab|新建控制台|新建标签页|新建查询)$/ })
        .first()
        .click();
    await expect(page.getByText('products · v1', { exact: true })).toHaveCount(2);
    await picker.click();
    await page.getByRole('option', { name: 'v2', exact: true }).click();
    await checkVersion(2);
    await execute(2, 123);
    for (const [version, count] of [
        [1, 100],
        [2, 123],
    ]) {
        await page
            .getByText('products · v' + version, { exact: true })
            .first()
            .click();
        await checkVersion(version);
        await expect(total).toHaveText(String(count));
        await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__.getValue())).toContain('snapshot ' + version);
    }
    for (const view of ['explorer', 'sql-console']) {
        await page
            .locator('a[href*="/' + connectionId + '/' + view + '"]')
            .first()
            .click();
        await page.waitForURL(url => url.pathname.endsWith('/' + view));
        if (view === 'explorer') await page.getByText('products', { exact: true }).first().waitFor();
    }
    await checkVersion(2);
    await expect(total).toHaveText('123', { timeout: 15000 });
    assert.deepEqual(directSql, []);
    console.log('Native snapshot SQL, tab isolation and Explorer navigation passed');
}

async function testRetrieval(frame, mode) {
    console.log('Checking', mode, 'Playground');
    const table = frame.getByRole('button', { name: 'words', exact: true });
    await table.click({ timeout: 60000 });
    await frame.getByRole('button', { name: /^(Search|检索)$/ }).click();
    const source = frame.getByRole('combobox', { name: /Query source|查询来源/ });
    await source.click();
    await frame.getByRole('option', { name: /Query text|查询文本/ }).click();
    await frame.getByRole('searchbox', { name: /Query text|查询文本/ }).fill('Red triangle');
    const model = frame.getByRole('combobox', { name: /Embedding model|向量化模型/ });
    await expect(model).toContainText('crc32-words-64', { timeout: 30000 });
    await frame.getByRole('checkbox', { name: /Reranker|重排模型/ }).check();
    const run = frame.getByRole('button', { name: /^(Run search|运行检索)$/ });
    const before = { ...calls };
    await run.click();
    const prompt = page.getByRole('alertdialog');
    for (const expected of ['crc32-words-64', 'term-overlap']) {
        await expect(prompt).toContainText(expected, { timeout: 30000 });
        await expect(prompt).toContainText('Red triangle');
        if (process.env.DORY_PLAYGROUND_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.DORY_PLAYGROUND_SCREENSHOTS, mode + '-' + expected + '.png') });
        await prompt.getByRole('button').last().click();
    }
    await expect(frame.getByRole('listitem').first()).toContainText(/red triangle/i, { timeout: 30000 });
    await expect.poll(() => calls.rank).toBe(before.rank + 1);
    assert.equal(calls.embed, before.embed + 1);
    await expect(run).toBeEnabled();
    await run.click();
    await expect.poll(() => calls.rank, { timeout: 30000 }).toBe(before.rank + 2);
    await expect(prompt).toHaveCount(0);
    await expect(run).toBeEnabled();
    assert.equal(calls.embed, before.embed + 2);
    if (process.env.DORY_PLAYGROUND_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.DORY_PLAYGROUND_SCREENSHOTS, mode + '-results.png') });
    console.log(mode, 'authorized, embedded and reranked twice with one consent per scope');
}

try {
    if (sqlOnly) {
        const { createFixture } = await import(pathToFileURL(path.join(studio, 'fixtures/create.mjs')).href);
        fixture = await createFixture(base, 'sample', 0);
    } else {
        fixture = await realpath(path.join(studio, 'fixtures/retrieval/data'));
        assert.equal(fixture, path.join(studio, 'fixtures/retrieval/data'));
        local.listen(0, '127.0.0.1');
        await once(local, 'listening');
    }
    await launch();
    if (sqlOnly || !process.env.DORY_TEST_DEV_ONLY) await install();
    if (!sqlOnly && !process.env.DORY_TEST_INSTALLED_ONLY) {
        await page.goto(new URL('apps', root).href);
        await develop();
    }
} catch (error) {
    if (page)
        for (const frame of page.frames()) {
            const diagnostic = await frame
                .locator('body')
                .innerText({ timeout: 1000 })
                .catch(() => '');
            console.error(diagnostic.slice(0, 820));
        }
    throw error;
} finally {
    if (cli && cli.exitCode === null)
        try {
            process.kill(-cli.pid, 'SIGTERM');
        } catch {}
    if (app) {
        await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
        await app.close().catch(() => {});
    }
    if (web && web.exitCode === null) {
        const closed = once(web, 'close', { signal: AbortSignal.timeout(20000) }).catch(() => {});
        web.kill('SIGTERM');
        await closed;
    }
    if (local.listening) local.close();
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    await rm(base, { recursive: true, force: true });
    await rm(webRoot, { recursive: true, force: true });
}
