import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreSnapshotQuery, sameSnapshotQuery, snapshotQueryContext } from '../../app/(app)/[organization]/[connectionId]/sql-console/components/saved-queries/snapshot-query';

const images = { table: 'images', version: 4 };
const labels = { table: 'categories', version: 1 };
const sql = 'SELECT * FROM images JOIN categories ON images.category_id = categories.id';
const current = { sql, sources: [images, labels] };
const title = 'Category check';
const connectionId = 'app_demo';

test('personal, knowledge and history entries restore the same pinned tables without saving row content', () => {
    const sourceWithPreview = { ...images, row: 'private' };
    const context = snapshotQueryContext({ sql, sources: [sourceWithPreview, labels] });
    assert.deepEqual(context, { snapshotSources: [images, labels] });
    const shared = { title, sqlText: sql, context };
    for (const record of [shared, { ...shared, connectionId }]) {
        assert.deepEqual(restoreSnapshotQuery(record, connectionId), { ...current, title });
    }
});

test('a different connection, missing versions and malformed bindings cannot replay against the active tab', () => {
    const base = { title, sqlText: sql };
    assert.equal(restoreSnapshotQuery({ ...base, connectionId: 'app_other', context: snapshotQueryContext(current) }, connectionId), null);
    assert.equal(restoreSnapshotQuery(base, connectionId), null);
    const tooMany = Array.from({ length: 5 }, (_, index) => ({ table: 't' + index, version: 1 }));
    for (const snapshotSources of [[], [{ table: 'images' }], [{ ...images, version: 0 }], [images, images], tooMany]) {
        assert.equal(restoreSnapshotQuery({ ...base, context: { snapshotSources } }, connectionId), null);
    }
});

test('the native Saved indicator requires matching SQL, primary table, joined tables and versions', () => {
    assert.ok(sameSnapshotQuery(current, { ...current, sql: '  ' + sql + '\n', title }));
    assert.ok(!sameSnapshotQuery(current, null));
    assert.ok(!sameSnapshotQuery(current, { ...current, sql: sql + ' LIMIT 1' }));
    for (const sources of [[images], [labels, images], [{ ...images, version: 1 }, labels], [images, { ...labels, version: 2 }]]) {
        assert.ok(!sameSnapshotQuery(current, { sql, sources }));
    }
});
