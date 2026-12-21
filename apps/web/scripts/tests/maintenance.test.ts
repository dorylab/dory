import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { refreshMaintenance, startMaintenance, stopMaintenance } from '@/lib/server/maintenance';

const day = 86_400_000;

test('empty queues stay asleep until notified, even after the last sync is removed', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: day });
    t.after(() => stopMaintenance('knowledge'));
    let reads = 0;
    let runs = 0;
    let deadline: number | null = null;
    startMaintenance(
        'knowledge',
        async () => {
            reads++;
            return deadline;
        },
        async () => {
            runs++;
            deadline = null;
        },
    );
    await setImmediate();
    t.mock.timers.tick(day);
    assert.equal(reads, 1);
    deadline = Date.now() + 3600_000;
    refreshMaintenance('knowledge');
    await setImmediate();
    deadline = null;
    refreshMaintenance('knowledge');
    await setImmediate();
    t.mock.timers.tick(day);
    assert.equal(reads, 3);
    assert.equal(runs, 0);
    deadline = Date.now() + 30_000;
    refreshMaintenance('knowledge');
    await setImmediate();
    t.mock.timers.tick(29_999);
    assert.equal(runs, 0);
    t.mock.timers.tick(1);
    await setImmediate();
    t.mock.timers.tick(day);
    assert.equal(runs, 1);
    assert.equal(reads, 5);
});

test('long retention timers never access storage before expiry and concurrent changes win', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: day });
    t.after(() => stopMaintenance('imports'));
    let reads = 0;
    let runs = 0;
    let deadline: number | null = null;
    startMaintenance(
        'imports',
        async () => {
            reads++;
            return deadline;
        },
        async () => {
            runs++;
            deadline = null;
        },
    );
    deadline = Date.now() + 30 * day;
    refreshMaintenance('imports');
    await setImmediate();
    t.mock.timers.tick(25 * day);
    assert.equal(reads, 2);
    assert.equal(runs, 0);
    t.mock.timers.tick(5 * day);
    await setImmediate();
    t.mock.timers.tick(30 * day);
    assert.equal(runs, 1);
    assert.equal(reads, 3);
});
