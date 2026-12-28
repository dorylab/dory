import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { hello, open, test as probe } from '../../driver/src/index.ts';
import { setup } from './fixture.ts';

test('manifest, connection, scan, query, insert and read-back', async (t) => {
    const { config, network } = await setup(t);
    const { capabilities, methods } = manifest.driver;
    assert.deepEqual(hello(), { protocolVersion: 1, capabilities, methods });
    await probe(config, undefined, network);
    const db = await open(config, undefined, network);
    t.after(() => db.close());
    assert.deepEqual(await db.capabilities(), { capabilities, methods });
    assert.deepEqual(await db.listTables({}), ['items']);
    const table = 'items';
    assert.deepEqual(
        (await db.describeTable({ table })).map((field) => field.name),
        ['id', 'name'],
    );
    assert.deepEqual(await db.scan({ table, columns: ['id'], limit: 1 }), {
        rows: [{ id: 'apple' }],
        total: 2,
        nextOffset: 1,
        hasMore: true,
    });
    assert.deepEqual(
        (await db.query({ table, filter: { name: 'Apple' } })).rows.map((row) => row.id),
        ['apple'],
    );
    const id = 'orange';
    const values = { id, name: 'Orange' };
    assert.deepEqual((await db.query({ table, id })).rows, []);
    assert.deepEqual(await db.insert({ table, id, values }), { affected: 1 });
    await assert.rejects(db.insert({ table, id, values: { name: 'Duplicate' } }));
    await db.close();
    await assert.rejects(db.query({ table, id }), /SESSION_CLOSED/);
    const next = await open(config, undefined, network);
    t.after(() => next.close());
    assert.deepEqual(await next.query({ table, id }), { rows: [{ id, values }], hasMore: false });
});

test('rejects invalid requests before writing', async (t) => {
    const { config, network } = await setup(t);
    const db = await open(config, undefined, network);
    t.after(() => db.close());
    const table = 'items';
    const values = { name: 'Orange' };
    await assert.rejects(db.query({ table, limit: 0 }));
    await assert.rejects(db.query({ table, filter: { unknown: 'x' } }));
    await assert.rejects(db.insert({ table, values }));
    await assert.rejects(db.insert({ table, id: '../bad', values }));
    await assert.rejects(db.insert({ table, id: 'orange', values: { id: 'other', ...values } }));
    await assert.rejects(db.insert({ table, id: 'orange', values }, AbortSignal.abort()));
    assert.equal((await db.scan({ table })).total, 2);
});
