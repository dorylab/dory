import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesCountedInsert } from '../../lib/server/work-change';

test('Work only counts inserts after a requested create on the same table', () => {
    const target = { schema: 'hacker_news', table: 'stories' };
    const create = { ...target, kind: 'createTable' as const, columns: [{ name: 'title', type: 'varchar' as const }] };
    const insert = { ...target, kind: 'insert' as const, columns: ['title'], rows: [['a'], ['b']] };
    const request = '创建 stories 表并插入2行';
    assert.ok(matchesCountedInsert([create, insert], 2, request));
    assert.ok(matchesCountedInsert([create, insert, insert], 4, 'Create a table and insert 4 rows'));
    assert.ok(matchesCountedInsert([insert], 2, '插入2行'));
    assert.equal(matchesCountedInsert([create, insert], 2, '插入2行'), false);
    assert.equal(matchesCountedInsert([create, insert], 2, '不要建表，只插入2行'), false);
    assert.equal(matchesCountedInsert([create, insert], 3, request), false);
    assert.equal(matchesCountedInsert([insert, create], 2, request), false);
    assert.equal(matchesCountedInsert([create, { ...insert, table: 'other' }], 2, request), false);
    assert.equal(matchesCountedInsert([create, { ...insert, schema: 'other' }], 2, request), false);
    assert.equal(matchesCountedInsert([insert, { ...target, kind: 'delete', where: [{ column: 'id', value: 1 }] }], 2, request), false);
});
