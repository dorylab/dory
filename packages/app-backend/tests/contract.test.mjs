import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { parseBackendContract, validateBackendValue } from '@getdory/app-protocol';
import { defineBackend } from '../dist/index.js';
import { defineContract, procedure, generateContract } from '../dist/contract.js';

test('typed procedure contracts generate portable data accepted by the host', () => {
    const contract = defineContract({
        query: procedure({
            input: z.object({ viewId: z.string().uuid(), limit: z.int().min(1).max(200), columns: z.array(z.string().max(512)).max(32).optional() }),
            output: z.object({ rows: z.array(z.record(z.string(), z.unknown())) }),
            chunk: z.string(),
        }),
    });
    const backend = defineBackend(contract, {
        async *query() {
            yield 'ready';
            return { rows: [] };
        },
    });
    const { query } = parseBackendContract({ methods: { query: {} } }, JSON.parse(JSON.stringify(generateContract(backend.contract)))).methods;
    const input = { viewId: '5b430761-fc13-48e4-886f-aec34b13c948', limit: 10, columns: ['a'] };
    assert.ok(validateBackendValue(query.input, input));
    assert.ok(validateBackendValue(query.output, { rows: [{ id: 1 }] }));
    assert.ok(validateBackendValue(query.progress, 0.5));
    assert.ok(validateBackendValue(query.chunk, 'ok'));
    for (const patch of [{ viewId: 'bad' }, { limit: 201 }, { limit: 1.2 }, { columns: [1] }, { unknown: 1 }])
        assert.equal(validateBackendValue(query.input, { ...input, ...patch }), false);
});
test('generation refuses checks and transformations that the host cannot reproduce', () => {
    for (const bad of [
        z.number().transform(n => n + 1),
        z.string().trim(),
        z.coerce.number(),
        z.number().refine(n => n % 2 === 0),
        z.string().superRefine(() => {}),
        z.object({ nested: z.string().refine(() => true) }),
    ]) {
        assert.throws(() => generateContract({ one: { input: bad, output: z.boolean() } }));
    }
});
