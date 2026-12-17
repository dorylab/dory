// Run after building @dory/app-host and producing local, unsigned release candidates.
// node --import tsx scripts/acceptance/backend-host-linux.mjs IMAGE DISCOVER_DIST STUDIO_DIST FIXTURE_A FIXTURE_B
// Pass the Studio fixtures/data sample and a separate generated sample with a 1,000 ID offset.
// Optional final argument: the Studio fixtures directory after running npm run retrieval.
// The original fixtures stay on the host. Only the disposable copies are mounted, read-only.
// IMAGE must contain Node 24 for the desired Linux architecture. No container networking, published ports,
// host database credentials, external catalog, global trust or persistent Docker volumes are used.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

import { catalogSchema, connectionCall } from '@getdory/app-protocol';
import { compileAppQuery, executeAppQuery } from '@dory/drivers/connection-app';

import { fixture, start } from '../../packages/drivers/scripts/tests/connection-app-fixture.ts';

const [image, discover, studio, fixtureA, fixtureB, retrieval] = process.argv.slice(2);
assert.ok(image && discover && studio && fixtureA && fixtureB, 'Expected IMAGE DISCOVER_DIST STUDIO_DIST FIXTURE_A FIXTURE_B');
const architecture = execFileSync('docker', ['image', 'inspect', image, '-f', '{{.Architecture}}'], { encoding: 'utf8' }).trim();
assert.ok(['arm64', 'amd64'].includes(architecture));
const arch = architecture === 'amd64' ? 'x64' : architecture;
async function candidate(directory, appId) {
    const catalog = catalogSchema.parse(JSON.parse(await readFile(join(directory, 'catalog-entry.json'), 'utf8')));
    const entry = catalog.apps.find(item => item.id === appId && item.arch === arch && item.platform === 'linux');
    assert.ok(entry?.backend && entry.contractSha256, 'Missing schema 2 backend for ' + appId + ' on ' + arch);
    assert.equal(entry.backend.runtime, 'javascript');
    assert.equal(entry.backend.abiVersion, 1);
    const name = basename(new URL(entry.url).pathname);
    assert.ok(name.endsWith('.doryapp'));
    const archive = resolve(directory, name);
    // Bind the temporary catalog signature to the actual package being mounted.
    const digest = createHash('sha256');
    for await (const data of createReadStream(archive)) digest.update(data);
    assert.equal(digest.digest('hex'), entry.sha256);
    return { entry, archive };
}

// The staged host supplies all assets through its real private RPC. A browser
// intercepts requests locally so neither server needs a reachable network port.
async function ready(browser, source, asset) {
    const page = await browser.newPage();
    const origin = 'https://app-host.test';
    try {
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
            if (!url.pathname.startsWith(source.prefix + '/')) return route.abort();
            const file = await asset(url.pathname.slice(source.prefix.length));
            if (!file) return route.abort();
            const headers = { 'Access-Control-Allow-Origin': '*' };
            if (file.type === 'text/html')
                headers['Content-Security-Policy'] =
                    "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; base-uri 'none'; script-src " +
                    origin +
                    source.prefix +
                    "/; style-src 'unsafe-inline' " +
                    origin +
                    source.prefix +
                    '/; img-src data: blob:';
            await route.fulfill({ contentType: file.type, body: Buffer.from(file.body, 'base64'), headers });
        });
        await page.goto(origin);
        for (const path of source.paths) {
            await page.evaluate(
                ({ prefix, path }) =>
                    new Promise((resolve, reject) => {
                        const frame = document.createElement('iframe');
                        frame.setAttribute('sandbox', 'allow-scripts');
                        const nonce = crypto.randomUUID();
                        const timer = setTimeout(() => reject(Error('Missing SDK readiness for ' + prefix + path)), 15000);
                        const hello = e => {
                            if (e.source !== frame.contentWindow || e.origin !== 'null' || e.data?.type !== 'dory:hello' || e.data.apiVersion !== 1 || e.data.nonce !== nonce)
                                return;
                            window.removeEventListener('message', hello);
                            const port = e.ports[0];
                            port.onmessage = ({ data }) => {
                                if (data.method !== 'ready') return;
                                clearTimeout(timer);
                                port.postMessage({ id: data.id, result: null });
                                frame.remove();
                                resolve();
                            };
                        };
                        window.addEventListener('message', hello);
                        frame.src = prefix + path + '#dory-nonce=' + nonce;
                        document.body.appendChild(frame);
                    }),
                { prefix: source.prefix, path },
            );
        }
        console.log('Verified staged SDK handshake', source.prefix, source.paths.join(', '));
    } finally {
        await page.close();
    }
}

const viewId = '268f3ce1-d27d-424f-b3ca-79a3f20a0313';

test('signed official apps through the packaged Linux App Host on ' + arch, { timeout: 300000 }, async t => {
    const folder = await mkdtemp(join(tmpdir(), 'dory-linux-host-'));
    t.after(() => rm(folder, { force: true, recursive: true }));
    const packages = [await candidate(discover, 'dory.discover'), await candidate(studio, 'dory.lancedb-studio')];
    const entries = packages.map(candidate => candidate.entry);
    const mounts = packages.flatMap(({ archive }, i) => ['-v', archive + ':/archive-' + i + ':ro']);
    await cp(resolve(fixtureA), join(folder, 'A'), { recursive: true });
    await cp(resolve(fixtureB), join(folder, 'B'), { recursive: true });
    if (retrieval) {
        await cp(resolve(retrieval, 'retrieval/data'), join(folder, 'search'), { recursive: true });
        for (const file of ['retrieval-server.mjs', 'retrieval-models.mjs', 'retrieval-embeddings.json']) await copyFile(resolve(retrieval, file), join(folder, file));
    }
    for (const file of ['host.mjs', 'worker.mjs', 'driver.mjs']) await copyFile(resolve('apps/web/dist-scripts/app-host', file), join(folder, file));
    await build({
        entryPoints: [resolve('scripts/acceptance/backend-host-guest.mjs')],
        outfile: join(folder, 'verify.mjs'),
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'esm',
        banner: { js: "import {createRequire as _createRequire} from 'node:module'; const require = _createRequire(import.meta.url);" },
    });
    execFileSync(
        'openssl',
        [
            'req',
            '-x509',
            '-newkey',
            'rsa:2048',
            '-nodes',
            '-keyout',
            'key.pem',
            '-out',
            'cert.pem',
            '-subj',
            '/CN=localhost',
            '-addext',
            'subjectAltName=IP:127.0.0.1',
            '-days',
            '1',
        ],
        { cwd: folder, stdio: 'ignore' },
    );
    const { connection, config, columns } = await fixture(t, 'duckdb');
    const range = { viewId, from: start, to: start + 2_500_000 };
    await writeFile(join(folder, 'input.json'), JSON.stringify({ entries, range, config, retrieval: !!retrieval }));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const child = spawn(
        'docker',
        [
            'run',
            '--rm',
            '--pull=never',
            '--platform',
            'linux/' + architecture,
            '-i',
            '--network=none',
            '--read-only',
            '--cap-drop=ALL',
            '--security-opt=no-new-privileges',
            '--tmpfs',
            '/tmp:rw,exec,size=1100m',
            '--user',
            process.getuid() + ':' + process.getgid(),
            '-v',
            folder + ':/verify:ro',
            ...mounts,
            '--entrypoint=node',
            image,
            '/verify/verify.mjs',
        ],
        { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    t.after(() => {
        if (child.exitCode === null) child.kill('SIGTERM');
    });
    const exit = once(child, 'exit');
    // A short-lived DuckDB test connection is held by the caller, like the Next query service.
    // Expose only validated, named-view query and aggregate requests to the container.
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    for await (const line of lines) {
        const request = JSON.parse(line);
        if (request.type === 'probe') {
            await ready(browser, request, async path => {
                child.stdin.write(JSON.stringify({ path }) + '\n');
                return JSON.parse((await lines.next()).value);
            });
            child.stdin.write('{"ready":true}\n');
            continue;
        }
        const { method, params } = connectionCall.parse(request);
        assert.ok(method === 'query' || method === 'aggregate');
        assert.equal(params.viewId, viewId);
        const result = await executeAppQuery(connection, compileAppQuery('duckdb', config, columns, params));
        child.stdin.write(JSON.stringify(result, (_, value) => (typeof value === 'bigint' ? String(value) : value)) + '\n');
    }
    assert.deepEqual(await exit, [0, null]);
});
