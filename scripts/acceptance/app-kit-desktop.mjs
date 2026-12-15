// node --import tsx scripts/acceptance/app-kit-desktop.mjs path/to/Dory.app [discover lancedb-studio]
// A fresh application profile and generated projects. Never touch a user's installed Dory.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';
import { setupProjects } from './app-kit-smoke.mjs';

const bundle = await realpath(process.argv[2]);
assert(!bundle.includes('/Applications/'));
execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
assert.match(signature.stderr, /flags=.*\(runtime\)/);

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
let app, page, profile, child;

async function start(cwd) {
    child = spawn('npm', ['run', 'dev', '--', '--desktop'], {
        cwd,
        detached: true,
        env: { ...process.env, DORY_DEV_NO_OPEN: '1', DORY_DEV_SCHEME: scheme, NEXT_TELEMETRY_DISABLED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => {
        if (!chunk.toString().includes('[PARSE_ERROR]')) console.warn(chunk.toString().slice(0, 300));
    });
    const pattern = new RegExp(scheme + '://app-dev\\?session=[0-9a-f-]{36}');
    await expect.poll(() => child.exitCode ?? pattern.test(output), { timeout: 100000 }).toBe(true);
    const url = output.match(pattern)[0];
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
    assert.deepEqual(await page.evaluate(() => window.doryAppDev.list()), []);
}
const frameUrl = () => page.locator('[data-testid=dev-workspace] iframe').getAttribute('src');
async function testHot(frame, root) {
    const file = path.join(root, 'src/App.tsx');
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
async function select(id, option) {
    await page.getByTestId('dev-' + id).click();
    await page.getByRole('option', { name: option }).first().click();
}
try {
    await setupProjects(base, ['event-explorer', 'local-notes'], false);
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
    await page.getByTestId('guest-sign-in').click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(connections|work)$/, { timeout: 60000 });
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

    console.log('Running signed Desktop with a new guest profile');
    const events = path.join(base, 'event-explorer');
    const frame = await start(events);
    await expect(frame.locator('tbody tr')).toHaveCount(100, { timeout: 20000 });
    await page.locator('button[data-testid=dev-inspector]').click();
    await expect(page.getByText('data.query', { exact: true }).first()).toBeVisible();
    if (process.env.KIT_SCREENSHOT) await page.screenshot({ path: process.env.KIT_SCREENSHOT });
    await page.locator('button[data-testid=dev-inspector]').click();
    await testHot(frame, events);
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
    await expect(notes.locator('tbody tr')).toHaveCount(50, { timeout: 15000 });
    const prev = await frameUrl();
    await page.getByTestId('dev-restart-driver').click();
    await expect.poll(frameUrl).not.toBe(prev);
    await expect(notes.locator('tbody tr')).toHaveCount(50, { timeout: 15000 });
    await notes.getByRole('button', { name: 'Open Explorer' }).click();
    await page.waitForURL(url => url.pathname.endsWith('/explorer') && url.searchParams.get('table') === 'notes');
    await expect(page.getByText('1–50 of 123').first()).toBeVisible({ timeout: 15000 });
    await page.goBack();
    await expect(notes.locator('tbody tr')).toHaveCount(50, { timeout: 15000 });
    await stop();
    console.log('CLI driver, restart and Explorer passed');
    for (const project of process.argv.slice(3)) {
        const next = await start(await realpath(project));
        await expect(next.locator('body')).toContainText(/events|products/i, { timeout: 25000 });
        const beforeReload = await frameUrl();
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
    if (app) await app.close().catch(() => {});
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    await rm(base, { recursive: true, force: true });
}
