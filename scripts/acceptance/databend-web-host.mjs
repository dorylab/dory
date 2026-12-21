// After building @dory/app-host, run from the Dory checkout:
// node --import tsx scripts/acceptance/databend-web-host.mjs /path/to/databend-studio/dist/review
// Set DORY_TEST_DATABEND_ENDPOINT (as seen inside Docker), DORY_TEST_DATABEND_USER
// and DORY_TEST_DATABEND_PASSWORD for a disposable database account with DDL rights.
// DORY_TEST_IMAGE, DORY_TEST_ARCH and DORY_TEST_DOCKER_NETWORK select the local
// Node 24 Linux image, package architecture and network, including container:<fixture>.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { ready } from './staged-app-ready.mjs';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAppService } from '../../packages/app-host/src/server/service.ts';

if (process.env.DORY_TEST_HOST_GUEST !== '1') {
    const { build } = await import('esbuild');
    const arch = process.env.DORY_TEST_ARCH ?? process.arch;
    const image = process.env.DORY_TEST_IMAGE ?? 'node:24-bookworm';
    const directory = resolve(process.argv[2]);
    const folder = await mkdtemp(join(tmpdir(), 'databend-accept-'));
    try {
        const index = existsSync(join(directory, 'catalog-v3.json')) ? 'catalog-v3.json' : 'catalog-entry.json';
        const raw = JSON.parse(await readFile(join(directory, index)));
        const entry = raw.apps.find(app => app.id === 'dory.databend-studio' && app.platform === 'linux' && app.arch === arch);
        assert.ok(entry, 'Expected matching Linux artifact');
        const archive = basename(new URL(entry.url).pathname);
        await copyFile(join(directory, archive), join(folder, archive));
        await writeFile(join(folder, 'catalog-entry.json'), JSON.stringify(raw));
        await copyFile(resolve('apps/web/dist-scripts/app-host/driver.mjs'), join(folder, 'driver.mjs'));
        await build({
            entryPoints: [resolve('scripts/acceptance/databend-web-host.mjs')],
            outfile: join(folder, 'verify.mjs'),
            platform: 'node',
            target: 'node24',
            bundle: true,
            format: 'esm',
            external: ['esbuild', '@playwright/test'],
            banner: { js: "import {createRequire as _require} from 'node:module'; const require = _require(import.meta.url);" },
        });
        const { chromium } = await import('@playwright/test');
        const browser = await chromium.launch();
        const child = spawn(
            'docker',
            [
                'run',
                '-i',
                '--rm',
                '--pull=never',
                '--platform',
                'linux/' + (arch === 'x64' ? 'amd64' : arch),
                '--network',
                process.env.DORY_TEST_DOCKER_NETWORK ?? 'bridge',
                '--read-only',
                '--cap-drop=ALL',
                '--security-opt=no-new-privileges',
                '--tmpfs',
                '/tmp:rw,size=256m',
                '--user',
                process.getuid() + ':' + process.getgid(),
                '-v',
                folder + ':/verify:ro',
                '-e',
                'DORY_TEST_HOST_GUEST=1',
                '-e',
                'DORY_TEST_DRIVER=/verify/driver.mjs',
                ...['DORY_TEST_DATABEND_ENDPOINT', 'DORY_TEST_DATABEND_USER', 'DORY_TEST_DATABEND_PASSWORD'].flatMap(key => ['-e', key]),
                '--entrypoint=node',
                image,
                '/verify/verify.mjs',
                '/verify',
            ],
            { stdio: ['pipe', 'pipe', 'inherit'], timeout: 120000 },
        );
        const exit = once(child, 'exit');
        try {
            const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
            for await (const line of lines) {
                const probe = JSON.parse(line);
                await ready(browser, probe, async path => {
                    child.stdin.write(JSON.stringify({ path }) + '\n');
                    return JSON.parse((await lines.next()).value);
                });
                child.stdin.write('{"ready":true}\n');
            }
            assert.deepEqual(await exit, [0, null]);
        } finally {
            if (child.exitCode === null) child.kill('SIGTERM');
            await browser.close();
        }
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
} else {
    await verify();
}

async function verify() {
    assert.equal(process.platform, 'linux');
    const directory = process.argv[2];
    const entries = JSON.parse(await readFile(join(directory, 'catalog-entry.json')));
    const entry = entries.apps.find(item => item.id === 'dory.databend-studio' && item.platform === 'linux' && item.arch === process.arch);
    assert.ok(entry);
    const archive = await readFile(join(directory, basename(new URL(entry.url).pathname)));
    const catalogUrl = 'https://catalog.test/catalog-v3.json';
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const catalog = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 1, apps: [entry] }));
    const files = new Map([
        [catalogUrl, catalog],
        [catalogUrl + '.sig', sign(null, catalog, privateKey).toString('base64')],
        [entry.url, archive],
    ]);
    const remote = {
        endpoint: process.env.DORY_TEST_DATABEND_ENDPOINT,
        username: process.env.DORY_TEST_DATABEND_USER,
        password: process.env.DORY_TEST_DATABEND_PASSWORD,
        database: 'default',
    };
    assert.ok(remote.endpoint && remote.username && remote.password);
    const root = await mkdtemp(join(tmpdir(), 'databend-host-'));
    const service = await createAppService(
        root,
        { url: catalogUrl, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) },
        process.env.DORY_TEST_DRIVER,
        async url => new Response(files.get(url), { status: files.has(url) ? 200 : 404 }),
        'server',
    );
    const api = service.api;
    const scope = { organizationId: 'alpha', userId: 'owner' };
    const connection = { id: 'app_' + randomUUID(), appId: entry.id, driverId: entry.driverId, appName: entry.name, name: 'Disposable Databend', configVersion: 1 };
    const open = (page, sqlWrite, location = remote) => api.open({ ...scope, connection, remote: location, fingerprint: 'test-grant', page, sqlRead: true, sqlWrite });
    const call = (session, method, params, id = randomUUID()) => api.call(scope, session.sessionId, id, { method, params });
    const sql = (session, statement, database) => call(session, 'executeSql', { sql: statement, database });
    const db = 'dory_accept_' + randomUUID().replaceAll('-', '');
    try {
        await api.manage('install', entry.id, 'installer');
        for (let attempt = 0; ; attempt++) {
            assert.ok(attempt < 300, 'App installation timed out');
            const state = await api.list('installer');
            if (state.failures?.[entry.id]) throw Error(state.failures[entry.id]);
            if (state.installed.some(item => item.manifest.id === entry.id && item.enabled)) break;
            if (state.probe) {
                const lines = createInterface({ input: process.stdin });
                const requests = lines[Symbol.asyncIterator]();
                process.stdout.write(
                    JSON.stringify({ prefix: '/dory-app/' + entry.id + '/' + entry.version, paths: state.probe.paths, apiVersion: state.probe.apiVersion }) + '\n',
                );
                for await (const line of requests) {
                    const request = JSON.parse(line);
                    if (request.ready) break;
                    const asset = await api.asset(entry.id, entry.version, request.path, 'installer');
                    if (asset) assert.ok(asset.staged);
                    process.stdout.write(JSON.stringify(asset ? { type: asset.type, body: await readFile(asset.path, 'base64') } : null) + '\n');
                }
                lines.close();
                await api.probe('installer', state.probe.token, true);
            }
            await delay(50);
        }
        assert.equal(await api.asset(entry.id, entry.version, '/driver/index.cjs'), null);
        await api.test({ organizationId: scope.organizationId, appId: entry.id, remote });
        const writer = await open('dory.sql-console', true);
        const reader = await open('dory.sql-console', false);
        const plugin = await open('overview', true);
        await assert.rejects(sql(plugin, 'SELECT 1'), /FORBIDDEN/);
        await assert.rejects(sql(reader, 'CREATE DATABASE ' + db), /SQL_READ_ONLY/);
        await sql(writer, 'CREATE DATABASE ' + db);
        try {
            await sql(writer, 'CREATE TABLE orders (id INT, amount DECIMAL(12,2))', db);
            await sql(writer, 'INSERT INTO orders VALUES (1, 45.25), (2, 60.30)', db);
            const invoke = (session, method, args) => call(session, 'invoke', { method, args });
            const source = { database: db, table: 'orders' };
            const [snapshot] = await invoke(reader, 'sqlRead_snapshots', { ...source, offset: 0 });
            assert.equal(snapshot.rows, '2');
            const restore = { ...source, snapshot: snapshot.id, name: 'restored' };
            await assert.rejects(invoke(reader, 'sqlWrite_restore', restore), /FORBIDDEN/);
            assert.equal((await invoke(plugin, 'sqlWrite_restore', restore)).status, 'done');
            assert.equal((await invoke(plugin, 'sqlWrite_restore', restore)).status, 'failed');
            assert.equal((await sql(reader, 'SELECT count(*) FROM restored', db)).rows[0][0].toString(), '2');
            assert.ok((await call(reader, 'listDatabases', {})).some(item => item.database === db));
            assert.ok((await call(reader, 'listTables', { database: db })).includes('orders'));
            assert.deepEqual(
                (await call(reader, 'describeTable', { database: db, table: 'orders' })).map(col => col.name),
                ['id', 'amount'],
            );
            assert.equal((await call(reader, 'scan', { database: db, table: 'orders', limit: 1 })).rows.length, 1);
            const result = await sql(reader, 'SELECT id, amount FROM orders ORDER BY id', db);
            assert.deepEqual(
                result.rows.map(row => row.map(String)),
                [
                    ['1', '45.25'],
                    ['2', '60.30'],
                ],
            );
            await sql(writer, 'INSERT OVERWRITE orders VALUES (2, 61.30), (3, 70.00)', db);
            const [updated] = await invoke(reader, 'sqlRead_snapshots', { ...source, offset: 0 });
            const diff = await invoke(reader, 'sqlRead_diff', { ...source, baseline: snapshot.id, snapshot: updated.id, keys: ['id'], offset: 0 });
            assert.deepEqual(diff.totals, { added: '1', removed: '1', modified: '1' });
            assert.deepEqual(diff.changes.map(row => row.kind), ['removed', 'modified', 'added']);
            await assert.rejects(api.call({ ...scope, organizationId: 'beta' }, reader.sessionId, randomUUID(), { method: 'listDatabases', params: {} }), /SESSION_CLOSED/);
            // Observe the real server's acknowledgement, including the query ID.
            // Delays alone can cancel a request before the database receives it.
            const slow = 'SELECT sleep(3) AS cancel_' + randomUUID().replaceAll('-', '');
            const started = Promise.withResolvers();
            const killed = Promise.withResolvers();
            let killPath;
            const proxy = createServer(async (req, res) => {
                try {
                    const chunks = [];
                    for await (const chunk of req) chunks.push(chunk);
                    const body = chunks.length ? Buffer.concat(chunks) : undefined;
                    const headers = new Headers();
                    for (const [key, value] of Object.entries(req.headers)) {
                        if (typeof value === 'string' && !['connection', 'content-length', 'transfer-encoding', 'host', 'accept-encoding'].includes(key)) headers.set(key, value);
                    }
                    const upstream = await fetch(new URL(req.url, remote.endpoint), { method: req.method, headers, body, redirect: 'error' });
                    const bytes = Buffer.from(await upstream.arrayBuffer());
                    for (const key of ['content-type', 'x-databend-route-hint']) {
                        if (upstream.headers.has(key)) res.setHeader(key, upstream.headers.get(key));
                    }
                    res.writeHead(upstream.status).end(bytes);
                    if (req.url === '/v1/query' && JSON.parse(body).sql === slow) {
                        const reply = JSON.parse(bytes);
                        assert.ok(['Starting', 'Running'].includes(reply.state));
                        killPath = '/v1/query/' + reply.id + '/kill';
                        started.resolve();
                    } else if (req.url === killPath && upstream.ok) {
                        killed.resolve();
                    }
                } catch (error) {
                    started.reject(error);
                    killed.reject(error);
                    res.destroy();
                }
            });
            proxy.listen(0, '127.0.0.1');
            await once(proxy, 'listening');
            const deadline = promise =>
                Promise.race([
                    promise,
                    delay(8000, undefined, { ref: false }).then(() => {
                        throw Error('Missing Databend cancellation acknowledgement');
                    }),
                ]);
            try {
                const observed = await open('dory.sql-console', true, { ...remote, endpoint: 'http://127.0.0.1:' + proxy.address().port });
                const id = randomUUID();
                const cancelled = assert.rejects(call(observed, 'executeSql', { sql: slow }, id), /SQL_OUTCOME_UNKNOWN/);
                await deadline(started.promise);
                await api.cancel(scope, observed.sessionId, id);
                await Promise.all([cancelled, deadline(killed.promise)]);
            } finally {
                proxy.closeAllConnections();
                proxy.close();
            }
            assert.deepEqual(
                (await sql(reader, 'SELECT 1')).rows.map(row => row.map(String)),
                [['1']],
            );
            await api.revoke({ organizationId: scope.organizationId, userId: scope.userId, connectionId: connection.id });
            await assert.rejects(sql(reader, 'SELECT 1'), /SESSION_CLOSED/);
        } finally {
            await sql(await open('dory.sql-console', true), 'DROP DATABASE IF EXISTS ' + db);
        }
        console.error('Signed Linux-' + process.arch + ' archive, Databend connection, DDL/DML, typed results, database-scoped Explorer, cancellation and session scope passed.');
    } finally {
        await service.stop();
        await rm(root, { recursive: true, force: true });
    }
}
