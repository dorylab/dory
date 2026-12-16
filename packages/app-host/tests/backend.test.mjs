import { createArtifact } from '@dory/app-runtime';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBackend, probeBackend, dataOperation } from '../src/backend.ts';
import { receiveBackend, tunnel } from '../src/backend-wire.ts';

const manifest = JSON.parse(await readFile(new URL('../../../tests/fixtures/apps/memory/dory.manifest.json', import.meta.url)));
manifest.backend = {
    runtime: 'javascript',
    abiVersion: 1,
    entry: 'backend/index.js',
    contract: 'backend/contract.json',
    methods: {
        report: { views: ['notes'], permissions: ['data.scan'] },
    },
};
function options(code, stream = false, input = { type: 'integer' }) {
    return {
        manifest,
        call: { method: 'report', viewId: 'notes', input: 2, stream },
        scope: 'user',
        connection: { id: 'app_1', name: 'notes', driverId: 'notes', directory: 'secret' },
        bundle: createArtifact(manifest, 'globalThis.__doryBackend={default:{handlers:{report:' + code + '}}}', {
            contractVersion: 1,
            methods: { report: { input, output: { type: 'integer' }, ...(stream ? { chunk: { type: 'string' } } : {}) } },
        }),
        operation: async () => 2,
    };
}
test('private call channel rechecks operation and streams with acknowledgements', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'backend-'));
    const path = join(dir, 'test.sock');
    const config = options('async function*(ctx,n){ await ctx.progress(0.5); const x=await ctx.data.scan({table:"notes"}); yield x; return n; }', true);
    const server = createServer(socket =>
        receiveBackend(socket, 'token', async ({ call }, cb) => runBackend({ ...config, call, onEvent: cb.event, operation: cb.operation, signal: cb.signal })),
    );
    server.listen(path);
    await once(server, 'listening');
    t.after(async () => {
        server.close();
        await rm(dir, { recursive: true, force: true });
    });
    const frames = [];
    const handlers = {
        signal: AbortSignal.timeout(5000),
        check: async () => {},
        operation: async (method, params) => {
            assert.equal(frames.length, 1);
            return dataOperation(
                { manifest, ...manifest.driver },
                method,
                params,
                () => assert.fail(),
                async data => data.params.table,
            );
        },
        event: async e => frames.push(e),
    };
    await assert.rejects(tunnel(path, 'bad')({ call: config.call }, handlers), /FORBIDDEN/);
    assert.equal(await tunnel(path, 'token')({ call: config.call }, handlers), 2);
    assert.deepEqual(frames, [
        { type: 'progress', seq: 0, value: 0.5 },
        { type: 'chunk', seq: 1, value: 'notes' },
    ]);
});
test('normalizes optional Desktop inputs to the same JSON representation as Web', async () => {
    const config = options('(_, input) => input.value', false, { type: 'object', properties: { value: { type: 'integer' }, key: { type: 'string' } }, required: ['value'] });
    config.call.input = { value: 2, key: undefined };
    assert.equal(await runBackend(config), 2);
});
test('guest scope, validation, nested permissions and per-call isolation', async () => {
    const config = options('async (ctx,n)=>{if(typeof process!=="undefined"||ctx.connection.directory||globalThis.last) throw Error();globalThis.last=1;return n;}');
    await probeBackend(config.manifest, config.bundle);
    for (const _ of [0, 1]) assert.equal(await runBackend(config), 2);
    await assert.rejects(runBackend({ ...config, call: { ...config.call, viewId: 'history' } }), /FORBIDDEN/);
    await assert.rejects(runBackend({ ...config, call: { ...config.call, input: '2' } }), /INVALID_INPUT/);
    await assert.rejects(runBackend(options('()=> "x"')), /INVALID_OUTPUT/);
    await assert.rejects(runBackend(options('ctx=>ctx.driver.invoke("countPinned",{})')), /FORBIDDEN/);
    await assert.rejects(runBackend(options('ctx=>ctx.http.request("a","b")')), /FORBIDDEN/);
    await assert.rejects(runBackend(options('ctx=>ctx.kv.get("me")')), /FORBIDDEN/);
    await assert.rejects(runBackend(options('async ctx=>{for(let i=0;i<33;i++)await ctx.data.scan({});return 0}')), /BACKEND_OPERATION_LIMIT/);
});
test('worker termination on cancellation and permission revocation during computation', async () => {
    const abort = new AbortController();
    const work = runBackend({ ...options('()=>{for(;;){}}'), signal: abort.signal });
    setTimeout(() => abort.abort(), 150);
    await assert.rejects(work, /CANCELLED/);
    let allowed = true;
    await assert.rejects(
        runBackend({
            ...options('async ctx=>ctx.data.scan({})'),
            check: async () => {
                if (!allowed) throw Error('SESSION_CLOSED');
            },
            operation: async () => {
                allowed = false;
                return 2;
            },
        }),
        /SESSION_CLOSED/,
    );
    assert.equal(await runBackend(options('()=>2')), 2);
});
