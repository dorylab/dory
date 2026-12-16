// PR 00. Use the signed worktree build and the independently built Studio release and its generated sample.
// node scripts/acceptance/app-native-smoke.mjs path/to/Dory.app path/to/lancedb-studio
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, copyFile, cp, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright';

const [bundleArg, studioArg] = process.argv.slice(2);
assert.ok(bundleArg && studioArg, 'Provide a signed Dory.app test build and a built PR 00 Studio fixture');
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const bundle = await realpath(bundleArg);
assert.ok(!bundle.includes('/Applications/'), 'Use a disposable build, never an installed Dory');
const hostPackage = JSON.parse(await readFile(new URL('../../apps/electron/package.json', import.meta.url), 'utf8'));
const executablePath = path.join(bundle, 'Contents/MacOS/Dory');
const project = await realpath(studioArg);
const studio = path.join(project, '.dory/build');
const db = path.join(project, 'fixtures/data');
assert.equal(JSON.parse(await readFile(path.join(studio, 'dory.manifest.json'), 'utf8')).schemaVersion, 2);
await access(path.join(db, 'products.lance'));
await access(path.join(studio, 'frontend/out/versions/index.html'));

function verify() {
    execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
    const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
    assert.equal(signature.status, 0);
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
}

verify();
const fingerprint = async () =>
    createHash('sha256')
        .update(await readFile(executablePath))
        .digest('hex');
const before = await fingerprint();
const id = randomUUID();
const profileId = 'com.dory.pr00.' + id;
const scheme = 'dory-pr00-' + id;
const timeout = 90000;
let profile;

async function launch() {
    const electron = await _electron.launch({
        executablePath,
        // Beta profile selection isolates electron-store, PGlite and the single-instance lock.
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            LANG: 'en_US.UTF-8',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: profileId,
            DORY_PROTOCOL_SCHEME: scheme,
        },
        timeout,
    });
    try {
        const info = await electron.evaluate(({ app }) => ({
            profile: app.getPath('userData'),
            packaged: app.isPackaged,
            version: app.getVersion(),
            electron: process.versions.electron,
        }));
        assert.equal(path.basename(info.profile), profileId);
        profile = info.profile;
        assert.equal(info.packaged, true);
        assert.equal(info.electron, hostPackage.devDependencies.electron);
        console.log('Signed desktop started', info.version, info.electron);
        const shell = await electron.firstWindow({ timeout });
        await shell.waitForURL(url => url.hostname === '127.0.0.1', { timeout });
        await shell.locator('body').waitFor({ state: 'visible', timeout });
        return { electron, shell };
    } catch (error) {
        await electron.close();
        throw error;
    }
}

async function openSqlTab(shell) {
    shell.setDefaultTimeout(20000);
    await shell.addLocatorHandler(shell.getByTestId('release-album'), () => shell.keyboard.press('Escape'));
    await shell.getByTestId('guest-sign-in').click();
    await shell.waitForURL(/\/[^/]+\/(?:connections|work)$/);
    const organization = new URL(shell.url()).pathname.split('/')[1];
    const base = new URL('/' + organization + '/', shell.url());
    await shell.goto(new URL('connections', base).href);
    const card = shell.getByTestId('connection-card').first();
    const connection = await card.getAttribute('data-connection-id');
    assert.ok(connection);
    await shell.goto(new URL(connection + '/sql-console', base).href);
    await shell
        .getByRole('button', { name: /^(New console|Add tab|新建控制台|新建标签页|新建查询)$/ })
        .first()
        .click();
    await shell.locator('.monaco-editor').first().waitFor();
    return shell.getByTestId('run-query').first().elementHandle();
}

async function probe(electron, root) {
    const result = await electron.evaluate(
        ({ utilityProcess }, { entry, db }) =>
            new Promise((resolve, reject) => {
                const child = utilityProcess.fork(entry, [], { serviceName: 'Dory app probe', env: { LANG: 'en_US.UTF-8' } });
                const timer = setTimeout(() => {
                    reject(new Error('Driver timed out'));
                    child.kill();
                }, 20000);
                let reply;
                child.once('spawn', () => child.postMessage(db));
                child.once('message', message => {
                    reply = message;
                    child.kill();
                });
                child.once('exit', code => {
                    clearTimeout(timer);
                    if (!reply?.result) reject(new Error(reply?.error ?? 'Driver exited before responding: ' + code));
                    else resolve(reply.result);
                });
            }),
        { entry: path.join(root, 'probe.cjs'), db },
    );
    assert.ok(result.tables.includes('products'));
    assert.deepEqual(result.versions, [1, 2]);
    assert.equal(result.rows.length, 50);
    assert.equal(new Set(result.rows.map(row => row.id)).size, 50);
    assert.deepEqual(result.rows[0], { id: 1, name: 'Product 001' });
    console.log('External native driver read', result.rows.length, 'rows and', result.versions.length, 'versions, process terminated');
    return result.rows;
}

// A disposable loopback-origin shell exercises the real SDK handshake and both
// built Vite pages. It presents only the projection read by the utility process.
function renderProbeShell(rows) {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    const origin = 'dory-app://studio';
    let viewId = 'datasets';
    window.addEventListener('message', event => {
        if (event.origin !== origin || event.source !== iframe.contentWindow || event.data?.type !== 'dory:hello' || event.data.apiVersion !== 1) return;
        const channel = new MessageChannel();
        channel.port1.onmessage = ({ data: { id, method, params } }) => {
            let result;
            if (method === 'getContext')
                result = {
                    locale: 'en',
                    theme: 'light',
                    methods: ['listVersions'],
                    backend: { methods: ['listDatasets', 'getDatasetPage', 'getVersions'] },
                    workspaceMode: 'full',
                    viewId,
                };
            else if (method === 'getViewState') result = { table: 'products' };
            else if (method === 'backend') {
                if (params.method === 'listDatasets') result = ['products'];
                else if (params.method === 'getDatasetPage')
                    result = {
                        rows,
                        fields: [
                            { name: 'id', type: 'Int32' },
                            { name: 'name', type: 'Utf8' },
                        ],
                        total: rows.length,
                        nextOffset: rows.length,
                        hasMore: false,
                    };
                else if (params.method === 'getVersions') result = [];
            } else if (method === 'openView' && ['datasets', 'versions'].includes(params.view)) {
                viewId = params.view;
                iframe.src = origin + '/' + viewId + '/';
            }
            channel.port1.postMessage({ id, result });
        };
        iframe.contentWindow.postMessage({ type: 'dory:connect', apiVersion: 1 }, origin, [channel.port2]);
    });
    iframe.src = origin + '/datasets/';
    iframe.width = '1200';
    iframe.height = '750';
    document.body.append(iframe);
}

async function pages(electron, root, rows) {
    const newWindow = electron.waitForEvent('window', { timeout: 15000 });
    await electron.evaluate(
        async ({ BrowserWindow, session }, { root, html }) => {
            const fs = process.getBuiltinModule('node:fs');
            const path = process.getBuiltinModule('node:path');
            const isolated = session.fromPartition('dory-pr00');
            const shell = 'http://127.0.0.1:49150/';
            isolated.protocol.handle('http', request =>
                request.url === shell ? new Response(html, { headers: { 'Content-Type': 'text/html' } }) : new Response(null, { status: 403 }),
            );
            isolated.protocol.handle('dory-app', request => {
                const url = new URL(request.url);
                const file = path.resolve(root, '.' + decodeURIComponent(url.pathname), url.pathname.endsWith('/') ? 'index.html' : '');
                if (url.hostname !== 'studio' || !fs.existsSync(file) || !fs.realpathSync(file).startsWith(root + path.sep)) return new Response(null, { status: 404 });
                const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.txt': 'text/plain' };
                return new Response(fs.readFileSync(file), { headers: { 'Content-Type': mime[path.extname(file)] ?? 'application/octet-stream' } });
            });
            const win = new BrowserWindow({
                show: false,
                webPreferences: { session: isolated, nodeIntegration: false, contextIsolation: true, sandbox: true },
            });
            await win.loadURL(shell);
        },
        {
            root: path.join(root, 'frontend/out'),
            html: '<!doctype html><body><script>(' + renderProbeShell.toString() + ')(' + JSON.stringify(rows).replaceAll('<', '\\u003c') + ')</script>',
        },
    );
    const page = await newWindow;
    page.setDefaultTimeout(10000);
    const frame = page.frameLocator('iframe');
    await frame.locator('[data-studio-ready=true]').waitFor();
    await frame.getByRole('heading', { name: 'Datasets' }).waitFor();
    await frame.locator('tbody tr').nth(49).waitFor();
    assert.deepEqual(
        await frame.locator('tbody tr td:last-child').allTextContents(),
        rows.map(row => row.name),
    );
    await frame.getByRole('button', { name: 'Versions' }).click();
    await frame.getByRole('heading', { name: 'Versions' }).waitFor();
    const plugin = page.frames().find(item => item.url() === 'dory-app://studio/versions/');
    assert.ok(plugin, 'Expected a stable app URL after navigation');
    assert.equal(await plugin.evaluate(() => typeof window.require === 'undefined' && !window.electron), true);
    await Promise.all([plugin.waitForNavigation(), plugin.evaluate(() => location.reload())]);
    await frame.locator('[data-studio-ready=true]').waitFor();
    await frame.getByRole('heading', { name: 'Versions' }).waitFor();
    await frame.getByRole('button', { name: 'Datasets' }).click();
    await frame.getByRole('heading', { name: 'Datasets' }).waitFor();
    console.log('Rendered 50 rows, navigated, refreshed and returned');
    await page.close();
}

try {
    let firstRows;
    for (let run = 0; run < 2; run++) {
        const { electron, shell } = await launch();
        try {
            const root = path.join(profile, 'data/apps/pr00');
            if (!run) {
                await mkdir(root, { recursive: true });
                await cp(path.join(studio, 'driver'), path.join(root, 'driver'), { recursive: true, verbatimSymlinks: true });
                await cp(path.join(studio, 'frontend/out'), path.join(root, 'frontend/out'), { recursive: true });
                await copyFile(new URL('./app-native-probe.cjs', import.meta.url), path.join(root, 'probe.cjs'));
            }
            const rows = await probe(electron, root);
            if (!run) firstRows = rows;
            assert.deepEqual(rows, firstRows);
            await shell.waitForFunction(() => Boolean(document.body.innerText.trim() && window.electron), null, { timeout: 20000 });
            await pages(electron, root, rows);
            const query = !run ? await openSqlTab(shell) : null;
            assert.deepEqual(await probe(electron, root), firstRows);
            if (query) {
                assert.ok(await query.isVisible(), 'SQL Console was lost when the process exited');
                console.log('SQL Console remained open');
            }
        } finally {
            await electron.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
            await electron.close();
        }
    }
    verify();
    assert.equal(await fingerprint(), before);
    console.log('Signed app smoke passed, executable SHA-256', before);
} finally {
    if (profile && path.basename(profile) === profileId) await rm(profile, { recursive: true, force: true });
}
