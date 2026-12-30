import assert from 'node:assert/strict';
import test from 'node:test';
import { batchPlan, taskCommand, type MutationCommand } from '@getdory/app-protocol';
import { PluginBatch, type BatchIO } from '../../apps/web/lib/server/apps/plugin-batch';

const mutation = { table: 'notes', method: 'update', values: { archived: true } };
function fixture() {
    const ids = Array.from({ length: 2305 }, (_, i) => String(i));
    const writes: MutationCommand[] = [];
    const versions = new Map<string, number>();
    const io: BatchIO = {
        async checkpoint() {},
        async plan(plan, cursor) {
            const selected = plan.ids ?? (cursor ? ids.slice(Number(cursor) - 1, Number(cursor) + 500) : []);
            const next = plan.ids ? null : !cursor ? '1' : Number(cursor) + 500 < ids.length ? String(Number(cursor) + 500) : null;
            return { mutation, items: selected.map(id => ({ id, version: versions.get(id) ?? 0 })), cursor: next };
        },
        async write(change) {
            writes.push(change);
            return 'success';
        },
    };
    const task = new PluginBatch('revision', { selector: { folder: 'inbox' }, action: 'archive' }, 1000, io);
    return { io, task, writes, ids, versions };
}
test('an empty first page and duplicate notes produce three separately approved batches', async () => {
    const { task, writes, ids, versions } = fixture();
    assert.throws(() => task.confirm(0));
    await task.scan();
    assert.equal(task.entries.length, 2305);
    assert.equal(task.view(0).items.length, 50);
    ids.push('later');
    versions.set('1000', 1);
    versions.set('1001', 2);
    for (const offset of [0, 1000, 2000]) {
        assert.equal(task.summary().remaining, 2305 - offset);
        const promise = task.confirm(offset);
        assert.throws(() => task.confirm(offset));
        await promise;
        assert.throws(() => task.confirm(offset));
    }
    assert.equal(task.status, 'done');
    assert.equal(task.counts.success, 2303);
    assert.equal(task.counts.skipped, 2);
    assert.equal(task.summary().remaining, 0);
    assert.ok(writes.every(w => !['1000', '1001', 'later'].includes(String(w.params.id))));
    assert.deepEqual(writes[0], { method: 'update', params: { id: '0', table: 'notes', version: 0, values: { archived: true } } });
});
test('stop during a write retains its result and never submits the remainder', async () => {
    const { task, writes, io } = fixture();
    await task.scan();
    await task.confirm(0);
    const write = io.write;
    io.write = async (...args) => {
        task.stop();
        return write(...args);
    };
    await task.confirm(1000);
    assert.equal(writes.length, 1001);
    assert.equal(task.status, 'stopped');
    assert.equal(task.summary().remaining, 1304);
    assert.throws(() => task.confirm(2000));
});
test('incomplete scans, changed templates and substituted IDs fail closed', async () => {
    assert.equal(batchPlan.safeParse({ action: 'archive', selector: {}, ids: ['a'] }).success, false);
    assert.equal(taskCommand.safeParse({ op: 'confirm', id: crypto.randomUUID(), offset: 0, ids: ['x'] }).success, false);
    for (const result of [
        { items: [], mutation, cursor: 'loop' },
        { items: [{ id: 'b', version: 0 }], mutation, cursor: null },
        { items: [{ id: 'a', version: 0 }], mutation: { method: 'delete', table: 'notes' }, cursor: null },
    ]) {
        const { io, writes } = fixture();
        const task = new PluginBatch('v', { action: 'archive', ids: ['a'] }, 10, io);
        await task.scan();
        io.plan = async () => result;
        await task.confirm(0);
        assert.equal(task.status, 'failed');
        assert.equal(writes.length, 0);
    }
});
test('warnings are skipped and a shared approval timestamp applies only to declared fields', async () => {
    const { io, writes } = fixture();
    io.plan = async ({ ids }) => ({
        items: ids?.map(id => (id === 'a' ? { id, warning: 'locked' } : { id, version: 'edition-2' })),
        mutation: { ...mutation, timeOffsetsMs: { reviewAt: 60000 } },
        cursor: null,
    });
    const task = new PluginBatch('v', { ids: ['a', 'b', 'c', 'b'], action: 'archive' }, 1000, io);
    await task.scan();
    assert.equal(task.view(0).items[0].warning, 'locked');
    const now = Date.now();
    await task.confirm(0);
    assert.equal(task.counts.skipped, 1);
    assert.equal(writes.length, 2);
    assert.ok(writes[0].method === 'update' && writes[1].method === 'update');
    assert.equal(writes[0].params.values.reviewAt, writes[1].params.values.reviewAt);
    assert.ok(Number(writes[0].params.values.reviewAt) >= now + 60000);
});
test('a stopped scan never offers a partial preview', async () => {
    const { io, task, writes } = fixture();
    io.plan = async () => {
        task.stop();
        return { items: [], cursor: 'next', mutation };
    };
    await task.scan();
    assert.equal(task.complete, false);
    assert.equal(task.status, 'stopped');
    assert.throws(() => task.confirm(0));
    assert.deepEqual(writes, []);
});
test('an interrupted request remains unknown and cannot be confirmed twice', async () => {
    const { io, task } = fixture();
    let calls = 0;
    io.write = async () => {
        calls++;
        throw Error('connection closed');
    };
    await task.scan();
    await task.confirm(0);
    assert.equal(task.counts.unknown, 1);
    assert.equal(task.summary().remaining, 2304);
    assert.throws(() => task.confirm(0));
    assert.equal(calls, 1);
});
