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

test('QuickJS forwards only a host-managed AI operation for declared handlers', async () => {
    const config = options('async ctx => (await ctx.ai.listModels()).length');
    const list = { ...manifest.backend.methods.report, permissions: ['ai.models.read'] };
    config.manifest = { ...manifest, backend: { ...manifest.backend, methods: { report: list } } };
    config.operation = async (method, args) => {
        assert.equal(method, 'ai.listModels');
        assert.deepEqual(args, [{}]);
        return [{ id: 'model', revision: '1', provider: 'foo', name: 'test', model: 'test', purpose: 'embedding', isDefault: true }];
    };
    assert.equal(await runBackend(config), 1);
    await assert.rejects(runBackend({ ...config, manifest }), /FORBIDDEN/);
});

test('reranker reprojects approved fields in snapshot order with internal IDs only', async () => {
    const { readRerankDocuments } = await import('../src/backend-data.ts');
    const driver = { ...manifest.driver, methods: ['readRerankFields'] };
    const session = { ...driver, manifest: { ...manifest, driver } };
    const projection = { table: 'notes', version: 3, rowIds: ['11', '5'], fields: ['caption', 'title'] };
    const input = { ...projection, modelId: 'model', revision: '1', text: 'query' };
    const documents = ['caption1\ntitle1', 'caption2\ntitle2'];
    assert.deepEqual(
        await readRerankDocuments(session, input, async call => {
            assert.deepEqual(call, { method: 'invoke', params: { method: 'readRerankFields', args: projection } });
            return documents;
        }),
        documents,
    );
    await assert.rejects(readRerankDocuments({ ...session, methods: [] }, input, assert.fail), /FORBIDDEN/);
    await assert.rejects(readRerankDocuments(session, { ...input, documents }, assert.fail), /INVALID_REQUEST/);
    await assert.rejects(
        readRerankDocuments(session, input, async () => ['text']),
        /INVALID_OUTPUT/,
    );
    await assert.rejects(
        readRerankDocuments(session, input, async () => [' ', 'text']),
        /RERANK_TEXT_MISSING/,
    );
    await assert.rejects(
        readRerankDocuments(session, input, async () => ['字'.repeat(2048), 'text']),
        /MESSAGE_TOO_LARGE/,
    );
    const rowIds = Array.from({ length: 129 }, (_, i) => String(i));
    await assert.rejects(
        readRerankDocuments(session, { ...input, rowIds }, async () => rowIds.map(() => 'x'.repeat(4096))),
        /MESSAGE_TOO_LARGE/,
    );
});
