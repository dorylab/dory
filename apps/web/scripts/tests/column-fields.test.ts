import assert from 'node:assert/strict';
import test from 'node:test';
import { columnKind, inferColumnFields, isSampledColumn, structFields } from '@/lib/connection/column-fields';

test('sidebar keeps native STRUCT fields and distinguishes vectors from lists and blobs', () => {
    const fields = structFields('STRUCT("line, item" VARCHAR, "a""b" DECIMAL(12,2), nested STRUCT(id INT, valid BOOLEAN))');
    assert.deepEqual(fields, [
        { name: 'line, item', type: 'VARCHAR' },
        { name: 'a"b', type: 'DECIMAL(12,2)' },
        { name: 'nested', type: 'STRUCT(id INT, valid BOOLEAN)' },
    ]);
    assert.equal(structFields(fields[2].type)[1].name, 'valid');
    assert.equal(isSampledColumn(fields[2].type), false);
    assert.equal(isSampledColumn('Nullable(Variant(UInt32, String))'), true);
    assert.equal(isSampledColumn('JSONB'), true);
    assert.deepEqual(['DOUBLE[32]', 'FLOAT[]', 'INT', 'BLOB', 'TIMESTAMP', 'BOOLEAN', 'VARCHAR', 'CUSTOM'].map(columnKind), [
        'vector',
        'array',
        'number',
        'binary',
        'time',
        'boolean',
        'text',
        'unknown',
    ]);
});

test('sample inference merges heterogeneous paths, bounds work and never includes values', () => {
    const sample = inferColumnFields(['{"name":"private","items":[{"price":10}]}', { name: 123, items: [{ price: 'hidden', active: true }] }, 'not JSON', null, '[1,2]']);
    assert.equal(sample.sampleCount, 5);
    assert.deepEqual(sample.fields, [
        { name: 'name', type: 'Mixed' },
        {
            name: 'items',
            type: 'ARRAY',
            children: [
                {
                    name: '[*]',
                    type: 'OBJECT',
                    children: [
                        { name: 'price', type: 'Mixed' },
                        { name: 'active', type: 'BOOLEAN' },
                    ],
                },
            ],
        },
        { name: '[*]', type: 'INTEGER' },
    ]);
    const rows = inferColumnFields([...Array(50).fill(null), { secret: 1 }]);
    assert.deepEqual(rows, { fields: [], sampleCount: 50, truncated: true });
    const wide = inferColumnFields([Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, i]))]);
    assert.equal(wide.fields.length, 100);
    assert.ok(wide.truncated);
    const deep = inferColumnFields([{ a: { b: { c: { d: { e: { f: 1 } } } } } }]);
    assert.ok(deep.truncated);
    assert.equal(JSON.stringify(deep).includes('"f"'), false);
});

test('Arrow string fields use the native text column icon', () => {
    assert.equal(columnKind('Utf8'), 'text');
    assert.equal(columnKind('LargeUtf8'), 'text');
});
