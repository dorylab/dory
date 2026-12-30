import assert from 'node:assert/strict';
import test from 'node:test';
import { RedisBatch, selection, type BatchIO } from '../../apps/web/lib/server/apps/redis-batch';

const token = 'a'.repeat(40) + ':-1';
function fixture() {
    const keys = Array.from({ length: 2305 }, (_, i) => String(i));
    const writes: string[] = [];
    const io: BatchIO = {
        async checkpoint() {},
        async read(method, args) {
            if (method === 'redisPage') {
                const { cursor } = args as { cursor: string };
                return { keys: cursor ? [...keys, keys[0]] : [], cursor: cursor ? null : 'next', skipped: 0 };
            }
            return { versions: (args as { keys: string[] }).keys.map(() => token) };
        },
        async write(_, args) {
            const key = (args as { id: string }).id;
            writes.push(key);
            return key === '1000' || key === '1001' ? 'skipped' : 'success';
        },
    };
    const task = new RedisBatch('revision', { pattern: '*', action: 'delete' }, 1000, io);
    return { io, task, writes, keys };
}
test('duplicate scan results and empty pages produce exactly three approvals', async () => {
    const { task, writes, keys } = fixture();
    assert.throws(() => task.confirm(0));
    await task.scan();
    assert.equal(task.entries.length, 2305);
    keys.push('later');
    for (const offset of [0, 1000, 2000]) {
        assert.equal(writes.length, offset);
        const promise = task.confirm(offset);
        assert.throws(() => task.confirm(offset));
        await promise;
        assert.throws(() => task.confirm(offset));
    }
    assert.equal(task.status, 'done');
    assert.equal(task.counts.success, 2303);
    assert.equal(task.counts.skipped, 2);
    assert.equal(task.summary().remaining, 0);
    assert.equal(writes.includes('later'), false);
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
test('incomplete scans, invalid plans and unmeasurable records fail closed', async () => {
    assert.equal(selection.safeParse({ action: 'delete', pattern: '*', keys: ['a'] }).success, false);
    assert.equal(selection.safeParse({ action: 'expire', keys: ['one'] }).success, false);
    const { task, io, writes } = fixture();
    io.read = async () => ({ keys: [], cursor: null, skipped: 1 });
    await task.scan();
    assert.equal(task.status, 'failed');
    assert.throws(() => task.confirm(0));
    io.read = async () => ({ versions: ['large', 'missing', token] });
    const selected = new RedisBatch('v', { keys: ['a', 'b', 'c'], action: 'persist' }, 1000, io);
    await selected.scan();
    await selected.confirm(0);
    assert.deepEqual(writes, ['c']);
    assert.equal(selected.counts.skipped, 2);
});

test('a stopped scan never offers a partial preview', async () => {
    const { io, task, writes } = fixture();
    io.read = async () => {
        task.stop();
        return { keys: ['a'], cursor: 'next', skipped: 0 };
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
