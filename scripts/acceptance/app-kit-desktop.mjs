// node --import tsx scripts/acceptance/app-kit-desktop.mjs path/to/Dory.app [discover lancedb-studio]
// Or pass --development after yarn workspace dory compile to exercise an unsigned local build.
// A fresh application profile and generated projects. Never touch a user's installed Dory.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';
import { setupProjects } from './app-kit-smoke.mjs';

const bundle = process.argv[2] === '--development' ? undefined : await realpath(process.argv[2]);
if (bundle) {
    assert(!bundle.includes('/Applications/'));
    execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
    const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
}

const id = 'com.dory.test.appkit.' + randomUUID();
const scheme = 'dory-kit-' + randomUUID();
const base = await realpath(await mkdtemp(path.join(tmpdir(), 'dory-kit-test-')));
const filename = path.join(base, 'otel.duckdb');
const instance = await DuckDBInstance.create(filename);
const conn = await instance.connect();
await conn.run("CREATE TABLE events AS SELECT i AS id, (current_timestamp - i*interval '1 second') AS timestamp, 'Live event '||i AS message FROM range(12) r(i)");
conn.closeSync();
instance.closeSync();
const before = await readFile(filename);
let app, page, profile, child, web;

// An isolated, unsigned host exercises the current checkout before a signed
// release exists. Never connect a test project to an existing Dory database.
async function developmentHost() {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = String(server.address().port);
    const origin = 'http://127.0.0.1:' + port;
    server.close();
    const secret = randomBytes(32).toString('base64url');
    const cwd = path.resolve('apps/web');
    const env = {
        ...process.env,
        DB_TYPE: 'pglite',
        PGLITE_DB_PATH: path.join(base, 'pglite'),
        DORY_DESKTOP_USER_DATA_PATH: path.join(base, 'runtime'),
        DORY_ARTIFACTS_FILESYSTEM_DIR: path.join(base, 'artifacts'),
        DORY_DEMO_RESOURCE_CACHE_DIR: path.join(base, 'demo'),
        DORY_LOCAL_FILES_STORAGE_DIR: path.join(base, 'files'),
        DORY_LOCAL_RUNTIME_SECRET: secret,
        DORY_RUNTIME: 'desktop',
        NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
        BETTER_AUTH_URL: origin,
        TRUSTED_ORIGINS: origin,
        NEXT_TELEMETRY_DISABLED: '1',
    };
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/dev-bootstrap.ts'], { cwd, env });
    web = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', port], {
        cwd,
        env,
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    await expect
        .poll(
            async () =>
                web.exitCode ??
                fetch(origin).then(
                    res => res.ok,
                    () => false,
                ),
            { timeout: 90000 },
        )
        .toBe(true);
    return { DORY_LOCAL_RUNTIME_SECRET: secret, ELECTRON_START_URL: origin };
}

async function start(cwd) {
    // Intercept the macOS launcher in the isolated fixture. Pairing URLs are
    // private and must never appear in CLI output.
    const pairing = path.join(base, 'pairing-' + randomUUID());
    await writeFile(path.join(base, 'open'), '#!/bin/sh\numask 077\nprintf %s "$1" > "$TEST_URL_FILE"\n', { mode: 0o700 });
    child = spawn('npm', ['run', 'dev', '--', '--desktop'], {
        cwd,
        detached: true,
        env: { ...process.env, PATH: base + ':' + process.env.PATH, TEST_URL_FILE: pairing, DORY_DEV_NO_OPEN: '0', DORY_DEV_SCHEME: scheme, NEXT_TELEMETRY_DISABLED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => {
        if (!chunk.toString().includes('[PARSE_ERROR]')) console.warn(chunk.toString().slice(0, 300));
    });
    await expect.poll(async () => child.exitCode !== null || !!(await readFile(pairing, 'utf8').catch(() => '')), { timeout: 100000 }).toBe(true);
    assert.equal(child.exitCode, null, 'The CLI exited before opening Dory.');
    assert.doesNotMatch(output, /app-dev\?session=/);
    const url = await readFile(pairing, 'utf8');
    assert.equal(new URL(url).protocol, scheme + ':');
    await rm(pairing);
    await app.evaluate(({ app }, value) => app.emit('open-url', { preventDefault() {} }, value), url);
    await page.getByTestId('dev-approve').waitFor();
    const project = await page.evaluate(async () => (await window.doryAppDev.list())[0]);
    assert.equal(project.status, 'pending');
    await assert.rejects(
        page.evaluate(p => window.doryAppDev.open(p.id, p.manifest.workspace.defaultView), project),
        /SESSION_CLOSED/,
    );
    await page.getByTestId('dev-approve').click();
    await page.getByTestId('dev-workspace').waitFor();
    const frame = page.frameLocator('[data-testid=dev-workspace] iframe');
    await frame.locator('body').waitFor({ timeout: 30000 });
    assert(await frame.locator('body').evaluate(() => !window.doryAppDev && !window.doryApps && !window.electron));
    console.log('Approved', project.manifest.id);
    return frame;
}
async function stop() {
    const done = once(child, 'close', { signal: AbortSignal.timeout(20000) });
    await page.getByTestId('dev-stop').click();
    await page.getByTestId('dev-workspace').waitFor({ state: 'detached' });
    await done;
    child = undefined;
    // The host rejects in-flight IPC when the active project route changes.
    await page.waitForURL(url => url.pathname.endsWith('/apps') && url.searchParams.get('tab') === 'development');
    await page.getByTestId('app-developer-guide').waitFor();
    assert.deepEqual(await page.evaluate(() => window.doryAppDev.list()), []);
}
const frameUrl = () => page.locator('[data-testid=dev-workspace] iframe').getAttribute('src');
async function testHot(frame, root) {
    const file = path.join(root, process.env.KIT_BACKEND ? 'src/Explorer.tsx' : 'src/App.tsx');
    const css = path.join(root, 'src/styles.css');
    const initial = await readFile(file, 'utf8');
    const style = await readFile(css, 'utf8');
    const origin = await frameUrl();
    const search = frame.getByLabel('Search events');
    await search.fill('unsaved draft');
    try {
        const n = Number(process.env.KIT_EDITS ?? 100);
        const durations = [];
        for (let i = 1; i <= n; i++) {
            const start = Date.now();
            const title = 'Events revision ' + i;
            await writeFile(file, initial.replace('Event Explorer', title));
            await frame.getByText(title, { exact: true }).waitFor({ timeout: 12000 });
            durations.push(Date.now() - start);
            await expect(search).toHaveValue('unsaved draft');
        }
        await writeFile(css, style + '\nbody { --hot-test: live; }\n');
        await expect.poll(() => frame.locator('body').evaluate(node => getComputedStyle(node).getPropertyValue('--hot-test').trim())).toBe('live');
        await writeFile(file, initial + '\nconst bad = < ;');
        await page.getByTestId('dev-workspace').getByRole('alert').waitFor();
        await writeFile(file, initial.replace('Event Explorer', 'Recovered'));
        await frame.getByText('Recovered', { exact: true }).waitFor();
        await expect(search).toHaveValue('unsaved draft');
        await expect(page.getByTestId('dev-workspace').getByRole('alert')).toHaveCount(0);
        assert.equal(await frameUrl(), origin);
        console.log(n + ' edits, median ' + durations.sort((a, b) => a - b)[Math.floor(n / 2)] + ' ms. CSS and error recovery retained draft and frame.');
    } finally {
        await writeFile(file, initial);
        await writeFile(css, style);
    }
}
async function testLocales(frame, root) {
    const manifest = JSON.parse(await readFile(path.join(root, 'dory.manifest.json'), 'utf8'));
    const view = manifest.workspace.views[0];
    // Wait for the SDK handshake before replacing the active frame.
    await expect(frame.locator('.dory-root h1')).toBeVisible({ timeout: 20000 });
    for (const [locale, greeting] of [
        ['zh', '你好，Dory'],
        ['ja', 'こんにちは、Dory'],
        ['es', 'Hola, Dory'],
        ['en', 'Hello Dory'],
    ]) {
        await select('locale', locale.toUpperCase());
        const title = locale === 'en' ? view.title : view.titleI18n[locale];
        await expect(page.getByRole('link', { name: title, exact: true }).and(page.locator('a[data-sidebar="menu-button"]'))).toBeVisible();
        // Locale changes replace the iframe. Re-resolve the active frame after navigation.
        const current = page.frameLocator('[data-testid=dev-workspace] iframe');
        await expect(current.locator('.dory-root[lang="' + locale + '"] h1')).toHaveText(view.id === 'home' ? greeting : title, { timeout: 20000 });
        if (view.id !== 'home') await expect(frame.locator('td').first()).toBeVisible({ timeout: 15000 });
    }
    console.log('Desktop locale matrix passed', manifest.id);
}

async function select(id, option) {
    await page.getByTestId('dev-' + id).click();
    await page.getByRole('option', { name: option }).first().click();
}
try {
    await setupProjects(base, ['event-explorer', 'local-notes', 'blank', 'blank-datasource'], false);
    app = await _electron.launch({
        ...(bundle ? { executablePath: path.join(bundle, 'Contents/MacOS/Dory') } : { args: [path.resolve('apps/electron/dist-electron/main.js')] }),
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            LANG: 'en_US.UTF-8',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
            ...(bundle ? {} : await developmentHost()),
        },
        timeout: 90000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(bundle));
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(25000);
    page.on('pageerror', error => console.warn(error.message.slice(0, 160)));
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
    await page.getByTestId('guest-sign-in').waitFor({ timeout: 90000 });
    // A cold dev bundle may still be hydrating when the sign-in form first paints.
    const login = page.waitForRequest(request => request.method() === 'POST' && request.url().includes('/api/auth/sign-in/anonymous'), { timeout: 10000 });
    await page.getByTestId('guest-sign-in').click();
    if (!(await login.catch(() => null)) && new URL(page.url()).pathname === '/sign-in') await page.getByTestId('guest-sign-in').click();
    await page.waitForURL(/\/[^/]+\/(connections|work)$/, { timeout: 150000 });
    await page.evaluate(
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

    console.log('Running ' + (bundle ? 'signed' : 'development') + ' Desktop with a new guest profile');
    const events = path.join(base, 'event-explorer');
    const frame = await start(events);
    await expect(frame.locator('tbody tr')).toHaveCount(100, { timeout: 20000 });
    await page.locator('button[data-testid=dev-inspector]').click();
    await expect(page.getByText('data.query', { exact: true }).first()).toBeVisible();
    if (process.env.KIT_SCREENSHOT) await page.screenshot({ path: process.env.KIT_SCREENSHOT });
    await page.locator('button[data-testid=dev-inspector]').click();
    await testLocales(frame, events);
    await testHot(frame, events);
    if (process.env.KIT_BACKEND) {
        const file = path.join(events, 'backend/index.ts');
        const source = await readFile(file, 'utf8');
        // The cleanup of testHot restores both files. Wait for React Refresh to
        // finish before starting a stream, because effect cleanup cancels it.
        await frame.getByRole('heading', { name: 'Event Explorer', exact: true }).waitFor();
        await expect(frame.locator('.activity strong')).toHaveText('10,000', { timeout: 15000 });
        const summary = frame.getByRole('button', { name: 'Stream summary' });
        await summary.click();
        await expect(frame.locator('[aria-live="polite"]').last()).toContainText('▂▃▅▇', { timeout: 15000 });
        const before = await frameUrl();
        const revision = () => page.evaluate(async () => (await window.doryAppDev.list())[0].revision);
        const previous = await revision();
        await writeFile(file, source.replace('yield text;', "yield 'Updated';"));
        await expect.poll(revision, { timeout: 25000 }).toBeGreaterThan(previous);
        await expect(frame.locator('.activity strong')).toHaveText('10,000', { timeout: 15000 });
        await summary.click();
        await expect(frame.locator('[aria-live="polite"]').last()).toContainText('Updated', { timeout: 15000 });
        assert.equal(await frameUrl(), before);
        console.log('Isolated backend, progress streaming and replacement passed');
    }
    await frame.getByLabel('Search events').fill('timeout');
    await frame.getByLabel('Search events').press('Enter');
    await expect(frame.locator('tbody tr').first()).toContainText('timeout');
    const previousFrame = await frameUrl();
    await page.getByTestId('dev-reload').click();
    await expect.poll(frameUrl).not.toBe(previousFrame);
    await expect(frame.getByLabel('Search events')).toHaveValue('timeout');
    await page.getByTestId('dev-source').click();
    await page.getByTestId('dev-live').click();
    await select('connection', /OTel/);
    await select('database', /otel/);
    await select('table', /events/);
    await page.getByTestId('dev-message').waitFor();
    await page.getByTestId('dev-grant').click();
    await expect(frame.locator('tbody tr')).toHaveCount(12, { timeout: 20000 });
    await expect(frame.locator('tbody tr').first()).toContainText('Live event');
    await expect(frame.getByLabel('Search events')).toHaveValue('');
    await stop();
    console.log('Single table switch and data separation passed');
    const notes = await start(path.join(base, 'local-notes'));
    await expect(notes.locator('tbody tr')).toHaveCount(process.env.KIT_BACKEND ? 123 : 50, { timeout: 15000 });
    await testLocales(notes, path.join(base, 'local-notes'));
    const prev = await frameUrl();
    await page.getByTestId('dev-restart-driver').click();
    await expect.poll(frameUrl).not.toBe(prev);
    await expect(notes.locator('tbody tr')).toHaveCount(process.env.KIT_BACKEND ? 123 : 50, { timeout: 15000 });
    if (process.env.KIT_BACKEND) {
        const favorite = notes.locator('button[aria-pressed]').first();
        await favorite.click();
        await expect(favorite).toHaveAttribute('aria-pressed', 'true');
    } else {
        await notes.getByRole('button', { name: 'Open Explorer' }).click();
        await page.waitForURL(url => url.pathname.endsWith('/explorer') && url.searchParams.get('table') === 'notes');
        await expect(page.getByText('1–50 of 123').first()).toBeVisible({ timeout: 15000 });
        await page.goBack();
        await expect(notes.locator('tbody tr')).toHaveCount(50, { timeout: 15000 });
    }
    await stop();
    console.log('CLI driver and restart passed');
    for (const name of ['blank', 'blank-datasource']) {
        const project = path.join(base, name);
        await testLocales(await start(project), project);
        await stop();
    }
    const guide = page.getByTestId('app-developer-guide');
    await expect(guide).toBeVisible({ timeout: 20000 });
    await expect(guide.locator('button')).toHaveCount(3);
    console.log('App Center developer guide passed');
    for (const project of process.argv.slice(3)) {
        const next = await start(await realpath(project));
        await expect(next.locator('body')).toContainText(/events|products/i, { timeout: 25000 });
        const beforeReload = await frameUrl();
        const manifest = JSON.parse(await readFile(path.join(project, 'dory.manifest.json'), 'utf8'));
        if (manifest.backend) {
            const entry = path.join(project, 'backend/index.ts');
            const before = await readFile(entry, 'utf8');
            const revision = () => page.evaluate(async () => (await window.doryAppDev.list())[0].revision);
            const previous = await revision();
            try {
                await writeFile(entry, before + '\n');
                await expect.poll(revision, { timeout: 30000 }).toBeGreaterThan(previous);
                assert.equal(await frameUrl(), beforeReload);
                await expect(next.locator('body')).toContainText(/events|products/i);
            } finally {
                await writeFile(entry, before);
            }
            console.log('Backend reload and stable Vite frame', manifest.id);
            await stop();
            continue;
        }
        const marker = path.join(project, 'frontend', 'dory-test-' + randomUUID() + '.css');
        await writeFile(marker, '/* Trigger a static export */', { flag: 'wx' });
        try {
            await expect.poll(frameUrl, { timeout: 90000 }).not.toBe(beforeReload);
            await expect(next.locator('body')).toContainText(/events|products/i, { timeout: 25000 });
            await stop();
            console.log('Static export and iframe reload', path.basename(project));
        } finally {
            await rm(marker, { force: true });
        }
    }
    assert.deepEqual(await readFile(filename), before);
    assert.equal((await page.evaluate(() => window.doryApps.list())).installed.length, 0);
} catch (error) {
    if (page) {
        console.error(
            (
                await page
                    .locator('body')
                    .innerText({ timeout: 1500 })
                    .catch(() => '')
            ).slice(-850),
        );
        for (const frame of page.frames().filter(f => f.url().startsWith('dory-app:')))
            console.error(
                frame.url(),
                (
                    await frame
                        .locator('body')
                        .innerText({ timeout: 1500 })
                        .catch(() => '')
                ).slice(0, 300),
            );
    }
    throw error;
} finally {
    if (child && child.exitCode === null) {
        try {
            process.kill(-child.pid, 'SIGTERM');
        } catch {}
    }
    if (app) {
        await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
        await app.close().catch(() => {});
    }
    if (web && web.exitCode === null) {
        const closed = once(web, 'close', { signal: AbortSignal.timeout(20000) });
        web.kill('SIGTERM');
        await closed;
    }
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    await rm(base, { recursive: true, force: true });
}
