import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { minimalProject } from './fixture.mjs';
import { compile, refresh } from '../src/compile.mjs';
import { pair, socketDirectory } from '../src/desktop.mjs';
import { launchDriver } from '../src/driver.mjs';

const driver = { entry: 'driver/index.cjs', capabilities: ['catalog.list'], methods: ['wait', 'crash'] };
const source = [
    "const features = { capabilities: ['catalog.list','data.scan'], methods: ['wait','crash','hidden'] };",
    'export const hello = () => ({ ...features, protocolVersion: 1 });',
    'export const test = ({ directory }: { directory: string }) => { if (!directory.endsWith("data")) throw Error("WRONG_DIRECTORY"); };',
    'export const open = () => ({',
    '    capabilities: () => features,',
    '    listTables: () => ["notes"],',
    '    invoke: ({method}, signal) => {',
    '        if (method === "crash") process.exit(19);',
    '        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));',
    '    },',
    '    close() {},',
    '});',
].join('\n');

async function scratch(t) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-kit-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, 'fixtures/data');
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, 'driver/src'), { recursive: true });
    await writeFile(join(root, 'driver/package.json'), '{"type":"module"}');
    await writeFile(join(root, 'driver/package-lock.json'), '{"lockfileVersion":3}');
    await writeFile(join(root, 'driver/src/index.ts'), source);
    return { root, directory };
}

test('development driver uses the CLI directory, intersects grants and supports cancellation and crash recovery', { timeout: 15000 }, async t => {
    const { root, directory } = await scratch(t);
    let exits = 0;
    const worker = launchDriver(root, driver, directory, () => exits++);
    t.after(worker.close);
    const grant = { capabilities: driver.capabilities, methods: driver.methods };
    assert.deepEqual(await worker.request('hello'), { protocolVersion: 1, ...grant });
    assert.deepEqual(await worker.request('open', { directory: 'not-the-cli-directory' }), grant);
    await assert.rejects(worker.request('invoke', { method: 'hidden', args: {} }), /FORBIDDEN/);
    await assert.rejects(worker.request('scan', { table: 'notes' }), /FORBIDDEN/);
    const waiting = assert.rejects(worker.request('invoke', { method: 'wait', args: {} }, 'q1'), /CANCELLED/);
    await worker.request('cancel', { requestId: 'q1' });
    await waiting;
    assert.deepEqual(await worker.request('listTables'), ['notes']);
    await assert.rejects(worker.request('invoke', { method: 'crash', args: {} }), /DRIVER_UNAVAILABLE/);
    assert.equal(exits, 1);
    const next = launchDriver(root, driver, directory);
    t.after(next.close);
    assert.deepEqual(await next.request('open'), grant);
});

test('Desktop pairing is single-use, private and supports driver restart and isolated page sessions', { skip: process.platform === 'win32', timeout: 15000 }, async t => {
    const { root, directory } = await scratch(t);
    const done = Promise.withResolvers();
    const snapshot = () => ({ type: 'build', revision: 2, manifest: { type: 'datasource', driver }, assets: {}, update: { type: 'dory:refresh' } });
    const host = await pair({ root, directory, scheme: 'dory-beta', snapshot, onStop: done.resolve, onBrowser: () => {} });
    t.after(host.close);
    const url = new URL(host.url);
    assert.equal(url.protocol, 'dory-beta:');
    const session = url.searchParams.get('session');
    const base = await socketDirectory();
    const path = join(base, session + '.sock');
    assert.equal((await lstat(base)).mode & 0o777, 0o700);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    const bad = createConnection(path);
    bad.write(JSON.stringify({ type: 'connect', session: randomUUID(), protocol: 1 }) + '\n');
    await once(bad, 'close');
    const client = createConnection(path);
    const reader = createInterface({ input: client })[Symbol.asyncIterator]();
    const send = message => client.write(JSON.stringify(message) + '\n');
    const receive = async () => JSON.parse((await reader.next()).value);
    const request = async (method, sessionId) => {
        const requestId = randomUUID();
        send({ type: 'driver', method, requestId, sessionId, params: {} });
        const reply = await receive();
        assert.equal(reply.requestId, requestId);
        return reply;
    };
    send({ type: 'connect', session, protocol: 1 });
    const initial = await receive();
    assert.equal(initial.type, 'build');
    assert.equal(initial.update, undefined);
    send({ type: 'driver', method: 'hello', sessionId: 'a', requestId: 'before-approval' });
    send({ type: 'accepted' });
    await request('open', 'a');
    await request('open', 'b');
    await request('close', 'a');
    assert.deepEqual((await request('listTables', 'b')).result, ['notes']);
    send({ type: 'restartDriver' });
    assert.equal((await receive()).type, 'driverChanged');
    assert.equal((await request('listTables', 'b')).error, 'SESSION_CLOSED');
    await request('open', 'b');
    host.revoke();
    send({ type: 'accepted' });
    assert.equal((await request('listTables', 'b')).error, 'SESSION_CLOSED');
    send({ type: 'stop' });
    await done.promise;
    host.close();
    await once(client, 'close');
    await assert.rejects(lstat(path), { code: 'ENOENT' });
});

test('Vite build shares project aliases, copies public assets and rejects symlinks and private modules', async t => {
    const { root } = await scratch(t);
    const manifest = { ui: { entry: '/' }, workspace: { views: [] } };
    await minimalProject(root, manifest);
    const frontend = join(root, 'frontend');
    await mkdir(join(frontend, 'public'));
    await writeFile(join(frontend, 'public/icon.svg'), '<svg/>');
    await writeFile(
        join(root, 'vite.config.ts'),
        'export default { resolve: { alias: { "@src": ' + JSON.stringify(join(frontend, 'src')) + ', "@private": ' + JSON.stringify(join(root, 'driver/src')) + ' } } };',
    );
    await writeFile(join(frontend, 'src/label.ts'), 'export default "custom label";');
    await writeFile(join(frontend, 'src/main.ts'), 'import label from "@src/label";document.title = label;');
    const build = () => compile(root, undefined, manifest);
    const assets = await build();
    assert.equal(Buffer.from(assets['/icon.svg'], 'base64').toString(), '<svg/>');
    assert.match(Buffer.from(assets['/assets/index.js'], 'base64').toString(), /custom label/);
    assert.deepEqual(refresh(assets, assets, 2), { type: 'dory:refresh', revision: 2, css: false, js: false });
    await writeFile(join(frontend, 'src/main.ts'), 'import config from "@private/index.ts?raw";document.title = config;');
    await assert.rejects(build);
    if (process.platform !== 'win32') {
        await writeFile(join(frontend, 'src/main.ts'), 'document.title = "safe";');
        await symlink(join(root, 'driver/src/index.ts'), join(frontend, 'public/driver.txt'));
        await assert.rejects(build);
    }
});

test(
    'Desktop CLI publishes only successful edits, restarts a changed driver and stops on host request',
    { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 25000 },
    async t => {
        const { root } = await scratch(t);
        const manifest = {
            schemaVersion: 2,
            apiVersion: 1,
            type: 'datasource',
            id: 'local.example',
            publisher: 'local',
            name: 'Example',
            version: '0.1.0',
            driver: { ...driver, id: 'local-example', name: 'Example', fields: [{ key: 'directory', kind: 'directory', required: true }] },
            workspace: { mode: 'composed', defaultView: 'notes', views: [{ id: 'notes', title: 'Notes', path: '/' }] },
            ui: { root: 'frontend/out', entry: '/' },
        };
        await minimalProject(root, manifest);
        const entry = join(root, 'frontend/src/main.ts');
        await writeFile(entry, "document.title = 'ok';");
        await writeFile(join(root, 'dory.manifest.json'), JSON.stringify(manifest));
        const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
        // Intercept the macOS opener without exposing a session ID on stdout.
        const pairing = join(root, 'pairing');
        await writeFile(join(root, 'open'), '#!/bin/sh\numask 077\nprintf %s "$1" > "$TEST_URL_FILE"\n', { mode: 0o700 });
        const processHandle = spawn(process.execPath, [cli, 'dev', '--desktop', '--json', '--locale', 'ja'], {
            cwd: root,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, PATH: root + ':' + process.env.PATH, TEST_URL_FILE: pairing, DORY_DEV_NO_OPEN: '0' },
        });
        const stopped = once(processHandle, 'exit');
        t.after(async () => {
            if (processHandle.exitCode === null) processHandle.kill('SIGKILL');
            await stopped;
        });
        const ready = Promise.withResolvers();
        let stderr = '';
        processHandle.stderr.on('data', data => (stderr += data));
        processHandle.on('exit', () => ready.reject(Error(stderr)));
        createInterface({ input: processHandle.stdout }).on('line', line => {
            assert.doesNotMatch(line, /session=|app-dev\?/);
            const event = JSON.parse(line);
            assert.equal(event.data.locale, 'ja');
            if (event.event === 'pairing') ready.resolve(event.data.target);
        });
        assert.equal(await ready.promise, 'desktop');
        const session = new URL(await readFile(pairing, 'utf8')).searchParams.get('session');
        const client = createConnection(join(await socketDirectory(), session + '.sock'));
        const reader = createInterface({ input: client })[Symbol.asyncIterator]();
        const send = message => client.write(JSON.stringify(message) + '\n');
        const receive = async type => {
            const message = JSON.parse((await reader.next()).value);
            assert.equal(message.type, type);
            return message;
        };
        const call = async method => {
            send({ type: 'driver', sessionId: 'test', requestId: randomUUID(), method, params: {} });
            return receive('result');
        };
        send({ type: 'connect', protocol: 1, session });
        const build = await receive('build');
        send({ type: 'accepted' });
        await call('open');
        assert.deepEqual((await call('listTables')).result, ['notes']);
        await writeFile(entry, 'document.title = ;');
        assert.ok((await receive('error')).message.length);
        await writeFile(entry, "document.title = 'fixed';");
        const fixed = await receive('build');
        assert.ok(fixed.revision > build.revision);
        assert.match(Buffer.from(fixed.assets['/assets/index.js'], 'base64').toString(), /fixed/);
        await writeFile(join(root, 'driver/src/index.ts'), source.replace('["notes"]', '["changed"]'));
        const changed = await receive('build');
        assert.match(changed.driverDigest, /^[a-f0-9]{64}$/);
        assert.notEqual(changed.driverDigest, fixed.driverDigest);
        assert.equal((await call('listTables')).error, 'SESSION_CLOSED');
        await call('open');
        assert.deepEqual((await call('listTables')).result, ['changed']);
        send({ type: 'stop' });
        assert.deepEqual(await stopped, [0, null]);
    },
);

test('only paired development drivers receive mode and host context across views', async t => {
    const { root, directory } = await scratch(t);
    const development = { sampleDirectory: directory, mode: 'sample' };
    await writeFile(
        join(root, 'driver/src/index.ts'),
        `
        const features = { capabilities: ['catalog.list'], methods: ['wait'] };
        export const hello = () => ({ protocolVersion: 1, ...features });
        export const test = () => {};
        export const open = ({development}) => ({
            capabilities: () => features,
            invoke({args}, signal, context) {
                if (args.mode) development?.setMode(args.mode);
                return [development?.mode ?? null, context?.browser.site ?? null];
            },
            close() {},
        });
    `,
    );
    async function check(state, args, context) {
        const worker = launchDriver(root, driver, directory, undefined, undefined, state);
        try {
            await worker.request('open', { development });
            return await worker.request('invoke', { method: 'wait', args }, randomUUID(), context);
        } finally {
            worker.close();
        }
    }
    const context = { browser: { site: 'test', endpoint: 'fixture' } };
    assert.deepEqual(await check(undefined, { context }, context), [null, null]);
    assert.deepEqual(await check(development, { mode: 'live' }, context), ['sample', 'test']);
    assert.deepEqual(await check(development, { context }), ['live', null]);
    await check(development, { mode: 'invalid' });
    assert.equal(development.mode, 'live');
});
