import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FilesystemObjectStore, ResultSetArtifactStore, type DoryArtifactStore } from '@dory/artifacts';
import { prefetchSerializableDataStream, rowDataStream } from '@dory/data-plane';
import { buildResultSetPreview, indexPreview, ParquetResultSetDataWriter, type ResultSetManifest } from '@dory/resultset';
import { PostgresResultSetsRepository } from '../../src/postgres/impl/result-sets/index.ts';

test('large Parquet cells are addressed by physical ordinal across batches, parts, filters and sorts', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'dory-lazy-'));
    const previous = process.env.DORY_RESULTSET_PARQUET_PART_ROWS;
    process.env.DORY_RESULTSET_PARQUET_PART_ROWS = '2';
    const store = new ResultSetArtifactStore(new FilesystemObjectStore(root));
    const payload = Buffer.alloc(3 * 1024 * 1024, 0x8f);
    const name = 'file"content';
    const columns = [
        { name: 'id', type: 'INTEGER' },
        { name, type: 'BLOB' },
        { name: 'notes', type: 'VARCHAR' },
        { name: '__dory_ordinal', type: 'BLOB' },
    ];
    const text = '中'.repeat(25000);
    const stream = rowDataStream({
        columns,
        metadata: { source: 'test' },
        batchRows: 2,
        rows: [
            [1, payload, 'first', payload],
            [2, null, 'second', payload],
            [3, Buffer.from([0, 255]), text, payload],
            [4, Buffer.alloc(65536, 7), 'last', payload],
        ],
    });
    const prefetched = await prefetchSerializableDataStream(stream, 1000, 2 * 1024 * 1024);
    assert.equal(prefetched.page.rows.length, 0);
    const writer = new ParquetResultSetDataWriter();
    const full = await writer.write({ artifactId: 'lazy', dataStream: prefetched.stream, target: null });
    try {
        assert.equal(full?.parts.length, 2);
        assert.equal(full.largeCells?.length, 7);
        assert.deepEqual(full.fullyDeferredColumns, ['__dory_ordinal']);
        const preview = buildResultSetPreview({ columns: [], rows: [{ id: 1 }, { notes: text }, { id: 3 }] });
        const manifest = {} as ResultSetManifest;
        indexPreview(manifest, preview, full, true);
        assert.equal(preview.previewRowCount, 3);
        indexPreview(manifest, preview, full, false);
        assert.equal(preview.previewRowCount, 1);
        assert.equal(preview.truncated, true);
        const owner = { organizationId: 'org', resultSetId: 'lazy', userId: 'user' };
        const { ref } = await store.putResultSet({
            organizationId: 'org',
            artifactId: 'lazy',
            manifest: {
                schema: columns.map(({ name, type }) => ({ name, databaseType: type })),
                rowCount: 4,
                largeCells: full.largeCells,
                fullyDeferredColumns: full.fullyDeferredColumns,
            } as ResultSetManifest,
            dataParts: full.parts,
        });
        const repo = new PostgresResultSetsRepository({ resultSets: store } as DoryArtifactStore);
        await repo.init({} as never);
        Object.assign(repo, { getRecord: async () => ({ artifactRefJson: ref }) });
        const params = { ...owner, sorts: [{ column: 'id', direction: 'desc' as const }], filters: [{ col: 'id', kind: 'number' as const, op: 'gt' as const, value: '1' }] };
        const grid = await repo.readRows({ ...params, deferLargeCells: true });
        assert.equal(grid.rowCount, 3);
        assert.equal(JSON.stringify(grid).length < 3000, true);
        assert.deepEqual(
            grid.rows.map(r => r[name]),
            [null, 'AP8=', null],
        );
        assert.equal(grid.deferredCells?.find(c => c.column === name)?.ordinal, 3);
        assert.equal(grid.deferredCells?.find(c => c.column === 'notes')?.row, 1);
        const page = await repo.readRows({ ...params, offset: 1, limit: 1, deferLargeCells: true });
        assert.equal(page.deferredCells?.[0]?.ordinal, 2);
        assert.deepEqual(await repo.readCell({ ...owner, ordinal: 3, column: name }), Buffer.alloc(65536, 7));
        assert.deepEqual(await repo.readCell({ ...owner, ordinal: 0, column: name }), payload);
        assert.equal((await repo.readCell({ ...owner, ordinal: 2, column: 'notes' }))?.toString(), text);
        assert.equal(await repo.readCell({ ...owner, ordinal: 4, column: name }), null);
        assert.equal(await repo.readCell({ ...owner, ordinal: 0, column: 'missing' }), null);
        const raw = await repo.readRows(params);
        assert.equal(raw.rows[1]?.notes, text);
        assert.equal(raw.rows[0]?.[name], Buffer.alloc(65536, 7).toString('base64'));
        assert.equal(raw.deferredCells, undefined);
        const indexed = await store.readManifest(ref);
        Object.assign(store, { readManifest: async () => ({ ...indexed, largeCells: undefined, updatedAt: 'legacy' }) });
        const legacy = await repo.readRows({ ...params, deferLargeCells: true });
        assert.deepEqual(legacy.rows, grid.rows);
        assert.deepEqual(
            legacy.deferredCells?.map(c => [c.ordinal, c.column, c.bytes]),
            grid.deferredCells?.map(c => [c.ordinal, c.column, c.bytes]),
        );
        assert.equal((await repo.readCell({ ...owner, ordinal: 2, column: 'notes' }))?.toString(), text);
        Object.assign(repo, { getRecord: async () => ({ artifactRefJson: ref, attachmentSource: { userId: 'other', chatId: 'other' } }) });
        await assert.rejects(repo.readCell({ ...owner, ordinal: 0, column: name }), /Private attachment/);
    } finally {
        if (previous == null) delete process.env.DORY_RESULTSET_PARQUET_PART_ROWS;
        else process.env.DORY_RESULTSET_PARQUET_PART_ROWS = previous;
        await full?.cleanup?.();
        await rm(root, { recursive: true, force: true });
    }
});

test('compact preview spans batches without dropping later rows or modifying the Parquet input', async () => {
    const payload = Buffer.from('00FF42'.repeat(100000), 'hex');
    const rows = Array.from({ length: 12 }, (_, i) => [i + 1, Buffer.alloc(i === 0 ? 17000 : 87000, i), '# Sample ' + (i + 1) + '\n' + 'Example text. '.repeat(6000), payload]);
    const source = rowDataStream({
        columns: [
            { name: 'id', type: 'INTEGER' },
            { name: 'picture', type: 'BLOB' },
            { name: 'notes', type: 'VARCHAR' },
            { name: 'payload', type: 'BLOB' },
        ],
        rows,
        batchRows: 4,
        metadata: { source: 'test' },
    });
    const preview = await prefetchSerializableDataStream(source, 1000, 2 * 1024 * 1024 - 1, { threshold: 65536, rows: 64 });
    assert.equal(preview.gridPreview?.rows.length, 12);
    assert.equal(preview.gridPreview?.cells.length, 35);
    assert.equal(preview.gridPreview?.rows[11]?.id, '12');
    assert.equal(preview.gridPreview?.cells.at(-1)?.ordinal, 11);
    assert.equal(preview.gridPreview?.rows[0]?.picture, Buffer.alloc(17000).toString('base64'));
    assert.ok(Buffer.byteLength(JSON.stringify(preview.gridPreview)) < 40000);
    assert.equal(preview.fallbackRows().length, 3);
    let count = 0;
    for await (const batch of preview.stream.batches()) {
        for (let i = 0; i < batch.numRows; i++) {
            assert.ok(payload.equals(batch.getChild('payload')!.get(i)));
            assert.equal(batch.getChild('notes')!.get(i), rows[count]![2]);
            count++;
        }
    }
    assert.equal(count, 12);
});
