import assert from 'node:assert/strict';
import test from 'node:test';

import { TableComparisonError, type TableComparisonSnapshot, type TableComparisonValue } from '@dory/drivers/types';

import { compareSnapshots, planComparison } from '../../lib/data-compare/compare';

const columns: TableComparisonSnapshot['columns'] = [
    { name: 'id', dataType: 'bigint', keyKind: 'integer', valueKind: 'integer' },
    { name: 'part', dataType: 'int', keyKind: 'integer', valueKind: 'integer' },
    { name: 'amount', dataType: 'decimal', keyKind: null, valueKind: 'decimal' },
    { name: 'note', dataType: 'varchar', keyKind: null, valueKind: 'text' },
    { name: 'metadata', dataType: 'json', keyKind: null, valueKind: null },
];

function snapshot(rows: TableComparisonValue[][], primaryKey = ['id', 'part']): TableComparisonSnapshot {
    const sorted = [...rows].sort((a, b) => (a[0] === b[0] ? Number(a[1]) - Number(b[1]) : BigInt(a[0]!) < BigInt(b[0]!) ? -1 : 1));
    return {
        columns,
        primaryKey,
        async readPage(names, after, cap) {
            const start = after ? sorted.findIndex(row => row[0] === after[0] && row[1] === after[1]) + 1 : 0;
            return sorted.slice(start, start + cap).map(row => names.map(name => row[columns.findIndex(column => column.name === name)]));
        },
        close() {},
    };
}

const signal = () => new AbortController().signal;

test('matches unordered composite keys and reports exact decimal, NULL and missing row differences', async () => {
    const a = snapshot([
        ['9007199254740993', '2', '100.01', null],
        ['-1', '1', '0.10', null],
        ['4', '1', '2', null],
    ]);
    const b = snapshot([
        ['7', '1', '3', null],
        ['9007199254740993', '2', '100.02', ''],
        ['-1', '1', '0.1000', null],
    ]);
    const result = await compareSnapshots(a, b, ['amount', 'note'], 3, signal());
    assert.equal(result.coverage, 'full');
    assert.deepEqual(result.excludedColumns, ['metadata']);
    assert.deepEqual([result.scannedSource, result.scannedTarget, result.sourceOnly, result.targetOnly, result.changed], [3, 3, 1, 1, 1]);
    assert.deepEqual(
        result.details.map(row => [row.kind, row.key.map(cell => cell.value)]),
        [
            ['sourceOnly', ['4', '1']],
            ['targetOnly', ['7', '1']],
            ['changed', ['9007199254740993', '2']],
        ],
    );
    assert.deepEqual(
        result.details[2].fields.map(field => [field.name, field.source.value, field.target.value]),
        [
            ['amount', '100.01', '100.02'],
            ['note', null, ''],
        ],
    );
});

test('budget boundary does not produce false matches or missing rows', async () => {
    const left = snapshot([
        ['1', '1'],
        ['2', '1'],
        ['3', '1'],
    ]);
    const right = snapshot([
        ['2', '1'],
        ['3', '1'],
    ]);
    const result = await compareSnapshots(left, right, [], 2, signal());
    assert.equal(result.coverage, 'limited');
    assert.deepEqual([result.sourceOnly, result.targetOnly, result.changed], [1, 0, 0]);
    assert.equal((await compareSnapshots(right, right, [], 2, signal())).coverage, 'full');
});

test('details are limited independently of totals and multiple pages are consumed', async () => {
    const left = snapshot(Array.from({ length: 280 }, (_, i) => [String(i), '1']));
    const result = await compareSnapshots(left, snapshot([]), [], 300, signal());
    assert.equal(result.coverage, 'full');
    assert.equal(result.sourceOnly, 280);
    assert.equal(result.details.length, result.detailLimit);
});

test('rejects incompatible key or unsupported values and observes cancellation', async () => {
    const a = snapshot([]);
    assert.throws(() => planComparison(a, snapshot([], ['part', 'id'])), new TableComparisonError('UnsupportedKey'));
    await assert.rejects(compareSnapshots(a, a, ['metadata'], 100, signal()), new TableComparisonError('UnsupportedValue'));
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(compareSnapshots(a, a, [], 100, controller.signal), { name: 'AbortError' });
});
