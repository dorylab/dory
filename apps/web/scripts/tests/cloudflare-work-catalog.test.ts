import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudflareWorkModels } from '../../lib/ai/model/cloudflare-work-catalog';
import { catalogEntry } from '../../lib/ai/model/cloudflare-catalog-entry';

const model = {
    model_id: 'example/tools',
    name: 'Tool chat',
    task: 'Text Generation',
    request_formats: ['chat-completions'],
    schema: { input: { properties: { messages: {}, tools: {}, stream: {} } } },
};
const base = 'openai/gpt-5.4-mini';

test('filters incompatible schemas, private models, and retired entries', () => {
    assert.equal(catalogEntry(model)?.id, model.model_id);
    for (const override of [
        { deprecated: true },
        { private: true },
        { task: 'Text-to-Image' },
        { request_formats: ['responses'] },
        { schema: { input: { properties: { messages: {}, stream: {} } } } },
        { properties: [{ property_id: 'planned_deprecation_date', value: '2020-01-01' }] },
    ]) {
        assert.equal(catalogEntry({ ...model, ...override }), null);
    }
});

test('GPT-6 Responses models are eligible only when the catalog supports tools and streaming', () => {
    const entry = {
        ...model,
        model_id: 'openai/gpt-6.3-astra',
        request_formats: ['responses'],
        schema: { input: { properties: { input: {}, tools: {}, stream: {} } } },
    };
    assert.equal(catalogEntry(entry)?.id, entry.model_id);
    assert.equal(catalogEntry({ ...entry, model_id: 'other/gpt-6.3-astra' }), null);
    assert.equal(catalogEntry({ ...entry, schema: { input: { properties: { input: {}, stream: {} } } } }), null);
});

test('reads live account pages and excludes snapshot models absent from an authoritative result', async t => {
    const calls = t.mock.method(globalThis, 'fetch', async (input: URL | string) => {
        const url = new URL(input);
        const page = Number(url.searchParams.get('page'));
        const result = url.pathname.endsWith('models/search') ? [] : [{ ...model, model_id: page === 1 ? model.model_id : 'example/next' }];
        return Response.json({ success: true, result, result_info: { per_page: 1, total_count: result.length ? 2 : 0 } });
    });
    const options = { accountId: 'account', gateway: 'gateway', apiKey: 'test-live' };
    const ids = (await cloudflareWorkModels(base, options)).map(row => row.id);
    assert.deepEqual(ids.sort(), ['example/next', 'example/tools']);
    await cloudflareWorkModels(base, options);
    assert.equal(calls.mock.callCount(), 3);
});

test('catalog read denied still offers cross-vendor chat models and preserves the configured default', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
    const models = await cloudflareWorkModels(base, { accountId: 'account', gateway: 'gateway', apiKey: 'test-denied' });
    assert.equal(models[0].id, base);
    assert.equal(models.find(row => row.id === 'openai/gpt-6.3-astra')?.label, 'GPT-6.3 Astra');
    for (const family of ['Kimi', 'GLM', 'MiniMax']) assert.ok(models.some(row => row.family.includes(family)));
});

test('shared worker schemas cannot override missing or negative function-calling capabilities', () => {
    const worker = { name: '@cf/example/test', task: { name: 'Text Generation' }, schema: model.schema, properties: [{ property_id: 'context_window', value: 8192 }] };
    assert.equal(catalogEntry(worker), null);
    const stored = catalogEntry(worker, undefined, true);
    assert.equal(stored?.supportsTools, false);
    const updated = catalogEntry({ ...worker, properties: [{ property_id: 'function_calling', value: true }] }, stored!);
    assert.ok(updated);
    assert.equal(updated.supportsTools, undefined);
    assert.equal(catalogEntry({ ...worker, properties: [{ property_id: 'function_calling', value: 'false' }] }, updated, true)?.supportsTools, false);
});
