import assert from 'node:assert/strict';
import test from 'node:test';

import { objectKey, objectKind, objectParents, type KnowledgeTarget } from '../../src/types/knowledge-object';

const target: KnowledgeTarget = { connectionId: 'db-1', database: 'sales', schema: 'a.b', table: 'Orders' };
test('directory and analysis use the same complete object identity', () => {
    assert.equal(objectKey(target), objectKey({ ...target, objectType: 'table' }));
    for (const delta of [
        { connectionId: 'db-2' },
        { catalog: 'c' },
        { database: 'warehouse' },
        { schema: 'public' },
        { schema: 'a', table: 'b.Orders' },
        { table: 'orders' },
        { objectType: 'view' },
    ] as const) {
        assert.notEqual(objectKey(target), objectKey({ ...target, ...delta }));
    }
});
test('derive only real ancestors, including flat sources and legacy references', () => {
    const ancestors = objectParents(target);
    assert.deepEqual(ancestors.map(objectKind), ['connection', 'database', 'schema']);
    assert.deepEqual(objectParents(ancestors[2]), ancestors.slice(0, 2));
    assert.deepEqual(objectParents(ancestors[0]), []);
    assert.deepEqual(objectParents({ ...target, schema: null }).map(objectKind), ['connection', 'database']);
    assert.deepEqual(objectParents({ ...target, schema: null, database: '' }).map(objectKind), ['connection']);
    assert.deepEqual(
        objectParents({ ...target, catalog: 'primary', objectType: 'view' }).map(p => p.catalog),
        [undefined, 'primary', 'primary'],
    );
});
