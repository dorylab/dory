import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotSchemaContext } from '../../app/(app)/[organization]/[connectionId]/sql-console/lib/snapshot-schema';

test('inline SQL generation receives only the snapshot schema, never records or driver metadata', () => {
    const table = { table: 'a "quoted" name', fields: [{ name: 'title', type: 'Utf8', sample: 'private value' }], directory: 'private grant', rows: [['private record']] };
    const context = snapshotSchemaContext([table]);
    assert.match(context, /Read-only DuckDB/);
    assert.doesNotMatch(context, /private/);
    assert.deepEqual(JSON.parse(context.slice(context.indexOf('\n') + 1)), [{ table: table.table, columns: [{ name: 'title', type: 'Utf8' }] }]);
});
