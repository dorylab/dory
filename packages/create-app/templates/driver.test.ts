import assert from 'node:assert/strict';
import { test } from 'vitest';
import { resolve } from 'node:path';
import { hello, open, test as probe } from '../../driver/src/index';

test('read-only directory, projection, pagination and cancellation', async () => {
    const options = { directory: resolve('fixtures/data') };
    const { signal } = new AbortController();
    assert.equal((await hello()).protocolVersion, 1);
    await probe(options, signal);
    const db = await open(options, signal);
    try {
        const page = await db.scan!({ table: 'notes', offset: 100, limit: 50, columns: ['id'] }, signal);
        assert.equal(page.rows.length, 23);
        assert.deepEqual(page.rows[0], { id: 101 });
        assert.equal(page.hasMore, false);
        assert.equal(await db.invoke!({ method: 'countPinned', args: {} }, signal), 18);
        await assert.rejects(async () => db.scan!({ table: 'notes', offset: 0, limit: 1 }, AbortSignal.abort()));
    } finally {
        await db.close();
    }
});
