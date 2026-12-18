import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestSchema, backendCallSchema, authorizeBackend, backendContext, parseBackendContract, validateBackendValue } from '../dist/index.js';
import source from '../../../tests/fixtures/apps/memory/dory.manifest.json' with { type: 'json' };
import connection from '../../../tests/fixtures/apps/extension/dory.manifest.json' with { type: 'json' };

const method = { views: ['events'], permissions: ['data.read'] };
const backend = { runtime: 'javascript', abiVersion: 1, entry: 'backend/index.js', contract: 'backend/contract.json', methods: { search: method } };
const service = { title: 'Model', authentication: 'bearer', operations: { generate: { method: 'POST', path: '/v1/generate', stream: true } } };

test('both app types support optional, page-scoped, bounded backends', () => {
    const manifest = manifestSchema.parse({ ...connection, backend });
    const features = { capabilities: ['data.read'], methods: [] };
    assert.deepEqual(authorizeBackend(manifest, 'events', features, 'search'), method);
    assert.deepEqual(backendContext(manifest, 'events', features), { methods: ['search'], services: {} });
    assert.equal(backendContext(connection, 'events', features), undefined);
    assert.throws(() => authorizeBackend(manifest, 'events', features, 'constructor'));
    assert.throws(() => authorizeBackend(manifest, 'elsewhere', features, 'search'));
    assert.throws(() => authorizeBackend(manifest, 'events', { ...features, capabilities: [] }, 'search'));
    const action = { views: ['notes'], permissions: ['data.scan'], driverMethods: ['countPinned'] };
    const database = manifestSchema.parse({ ...source, backend: { ...backend, methods: { search: action } } });
    assert.deepEqual(authorizeBackend(database, 'notes', source.driver, 'search'), action);
    assert.throws(() => authorizeBackend(database, 'notes', { ...source.driver, methods: [] }, 'search'));
    for (const patch of [
        { views: ['missing'] },
        { views: ['events', 'events'] },
        { permissions: ['data.scan'] },
        { permissions: ['sql.query'] },
        { permissions: ['data.export'] },
        { services: ['model'] },
        { driverMethods: ['countPinned'] },
    ])
        assert.throws(() => manifestSchema.parse({ ...connection, backend: { ...backend, methods: { search: { ...method, ...patch } } } }));
    for (const patch of [{ entry: 'frontend/out/index.js' }, { contract: 'backend/../contract.json' }, { runtime: 'node' }, { methods: {} }, { unknown: true }])
        assert.throws(() => manifestSchema.parse({ ...connection, backend: { ...backend, ...patch } }));
    const call = { method: 'search', input: {}, stream: false };
    assert.deepEqual(backendCallSchema.parse(call), call);
    for (const patch of [{ method: 'constructor' }, { input: undefined }, { method: '__proto__' }, { userId: 'another' }, { stream: 'yes' }])
        assert.throws(() => backendCallSchema.parse({ ...call, ...patch }));
});
test('only named operations with exact service-relative paths can be declared', () => {
    const declared = { ...backend, methods: { summarize: { views: ['events'], permissions: ['http.request', 'data.export'], services: ['model'] } } };
    assert.throws(() => manifestSchema.parse({ ...connection, backend: declared }));
    const parse = path =>
        manifestSchema.parse({ ...connection, backend: { ...declared, services: { model: { ...service, operations: { generate: { method: 'POST', path } } } } } });
    const app = parse('/v1/generate');
    const features = { capabilities: [], methods: [] };
    assert.deepEqual(backendContext(app, 'events', features).methods, []);
    assert.deepEqual(backendContext(app, 'events', features, { model: true }).methods, ['summarize']);
    for (const path of ['//test.example', 'https://test.example', '/../secret', '/%2f', '/x?a=1', '/x#foo']) assert.throws(() => parse(path));
});
test('contract validation rejects undeclared methods, schema code, references, unknown fields and non-JSON values', () => {
    const schema = { type: 'object', properties: { name: { type: 'string', minLength: 2 } }, required: ['name'], additionalProperties: false };
    const procedure = { input: schema, output: { type: 'integer' } };
    const parse = methods => parseBackendContract(backend, { contractVersion: 1, methods }).methods;
    const parsed = parse({ search: procedure }).search;
    assert.throws(() => parseBackendContract(backend, { search: procedure }));
    assert.equal(validateBackendValue({}, Number.MAX_SAFE_INTEGER + 1), false);
    assert.throws(() => manifestSchema.parse({ ...connection, schemaVersion: 1 }));
    assert.throws(() => manifestSchema.parse({ ...connection, backend: { ...backend, abiVersion: 2 } }));
    assert.ok(validateBackendValue(parsed.input, { name: 'abc' }));
    for (const value of [[], {}, null, { name: 'a' }, { foo: 'bar' }, { name: 'abc', extra: true }]) assert.equal(validateBackendValue(parsed.input, value), false);
    assert.equal(validateBackendValue(parsed.output, 2.5), false);
    assert.equal(validateBackendValue(parsed.progress, 2), false);
    assert.equal(validateBackendValue({}, new Date()), false);
    assert.equal(validateBackendValue({}, Number.NaN), false);
    for (const input of [{ $ref: 'http://example.org' }, { pattern: '.*' }, { type: 'javascript' }, 'x']) assert.throws(() => parse({ search: { ...procedure, input } }));
    for (const invalid of [{}, { search: procedure, test: procedure }, { wrong: procedure }]) assert.throws(() => parse(invalid));
});

test('retrieval privileges are per view and require data export and a declared projection driver', () => {
    const driver = { ...source.driver, methods: [...source.driver.methods, 'readRerankFields'] };
    const views = ['notes'];
    const methods = {
        list: { views, permissions: ['ai.models.read'] },
        embed: { views, permissions: ['ai.embed', 'data.export'] },
        rank: { views, permissions: ['ai.rerank', 'data.export'], driverMethods: ['readRerankFields'] },
    };
    const app = { ...source, minHostVersion: '0.40.1', driver, backend: { ...backend, methods } };
    const manifest = manifestSchema.parse(app);
    assert.deepEqual(backendContext(manifest, 'notes', driver).ai, ['ai.models.read', 'ai.embed', 'ai.rerank']);
    assert.equal(backendContext(manifest, 'other', driver).ai, undefined);
    assert.deepEqual(backendContext(manifest, 'notes', source.driver).ai, ['ai.models.read', 'ai.embed']);
    for (const permissions of [['ai.embed'], ['ai.rerank'], ['ai.rerank', 'data.export'], ['ai.models.read', 'data.export']]) {
        assert.throws(() => manifestSchema.parse({ ...app, backend: { ...backend, methods: { sample: { views, permissions } } } }));
    }
    assert.throws(() => manifestSchema.parse({ ...app, minHostVersion: '99.0.0' }));
    assert.throws(() => manifestSchema.parse({ ...app, minHostVersion: '0.40' }));
    assert.ok(manifestSchema.parse({ ...app, minHostVersion: '0.4.20' }));
});

test('retrieval input cannot inject transport, credentials, or arbitrary document text', async () => {
    const { aiAuthorizeSchema, aiEmbedSchema, aiRerankSchema } = await import('../dist/index.js');
    const common = { table: 'x', version: 1, modelId: 'abc', revision: 'rev', text: 'foo' };
    assert.ok(aiEmbedSchema.parse({ ...common, column: 'vec' }));
    assert.throws(() => aiEmbedSchema.parse({ ...common, column: 'vec', baseUrl: 'extra' }));
    const scoped = { ...common, fields: ['caption'] };
    assert.ok(aiAuthorizeSchema.parse({ ...scoped, purpose: 'rerank', candidateK: 200 }));
    assert.throws(() => aiAuthorizeSchema.parse({ ...scoped, purpose: 'rerank', candidateK: 201 }));
    const candidate = { ...scoped, rowIds: ['0', '1'] };
    assert.ok(aiRerankSchema.parse(candidate));
    for (const patch of [
        { fields: [] },
        { fields: ['caption', 'caption'] },
        { rowIds: ['1', '1'] },
        { rowIds: ['1.000'] },
        { headers: {} },
        { documents: ['text'] },
        { apiKey: 'test' },
        { text: '   ' },
    ]) {
        assert.throws(() => aiRerankSchema.parse({ ...candidate, ...patch }));
    }
});
