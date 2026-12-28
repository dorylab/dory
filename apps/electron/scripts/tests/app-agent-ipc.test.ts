import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

import { bindAppAgents } from '../../main/app-agent-ipc.js';

function standIn() {
    const replies: unknown[] = [];
    const child = Object.assign(new EventEmitter(), { connected: true, send: (msg: unknown) => replies.push(msg) });
    const request = (id = randomUUID()) => ({ type: 'dory:lance-read', id, userId: 'u', organizationId: 'org', input: { operation: 'list_connections', workId: 'w' } });
    return { child: child as unknown as ChildProcess, replies, request };
}

test('only scoped Lance requests are dispatched and native errors never cross the channel', async () => {
    const { child, replies, request } = standIn();
    const ok = request(),
        denied = request();
    let count = 0;
    bindAppAgents(child, {
        runPluginAgent: async () => assert.fail(),
        readLanceAgent: async (user, org, input) => {
            count++;
            if (user !== 'u' || org !== 'org') throw Error('private native detail');
            return input;
        },
    });
    child.emit('message', { ...ok, id: 'invalid' });
    child.emit('message', { ...ok, organizationId: undefined });
    child.emit('message', { ...ok, type: 'invoke' });
    child.emit('message', ok);
    child.emit('message', ok);
    child.emit('message', { ...denied, userId: 'other' });
    await setImmediate();
    assert.equal(count, 2);
    assert.deepEqual(replies, [
        { type: 'dory:lance-result', id: ok.id, result: ok.input },
        { type: 'dory:lance-result', id: denied.id, result: undefined },
    ]);
});

test('cancel, disconnect and capacity all fail closed', async () => {
    const { child, replies, request } = standIn();
    const signals: AbortSignal[] = [];
    bindAppAgents(child, {
        runPluginAgent: async () => assert.fail(),
        readLanceAgent: async (_user, _org, _input, signal) => {
            signals.push(signal);
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            return 'private result';
        },
    });
    const calls = Array.from({ length: 5 }, () => request());
    for (const call of calls) child.emit('message', call);
    assert.equal(signals.length, 4);
    assert.deepEqual(replies, [{ type: 'dory:lance-result', id: calls[4].id, result: undefined }]);
    child.emit('message', { type: 'dory:lance-cancel', id: calls[0].id });
    await setImmediate();
    assert.ok(signals[0].aborted);
    assert.deepEqual(replies[1], { type: 'dory:lance-result', id: calls[0].id, result: undefined });
    child.emit('disconnect');
    await setImmediate();
    assert.ok(signals.every(signal => signal.aborted));
    assert.doesNotMatch(JSON.stringify(replies), /private/);
});

test('plugin requests have a private request, result and cancellation channel', async () => {
    const { child, replies, request } = standIn();
    const ok = { ...request(), type: 'dory:plugin-request', input: { operation: 'list' } };
    const denied = { ...ok, id: randomUUID(), userId: 'other' };
    const cancelled = { ...ok, id: randomUUID(), input: { operation: 'write' } };
    let count = 0;
    bindAppAgents(child, {
        readLanceAgent: async () => assert.fail(),
        runPluginAgent: async (user, org, input, signal) => {
            count++;
            if (user !== 'u' || org !== 'org') throw Error('private credentials');
            if (input === cancelled.input) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            return input;
        },
    });
    child.emit('message', { ...ok, id: 'invalid' });
    child.emit('message', { ...ok, organizationId: undefined });
    child.emit('message', ok);
    child.emit('message', ok);
    child.emit('message', { type: 'dory:lance-cancel', id: ok.id });
    child.emit('message', denied);
    child.emit('message', cancelled);
    child.emit('message', { type: 'dory:plugin-cancel', id: cancelled.id });
    await setImmediate();
    assert.equal(count, 3);
    assert.deepEqual(replies, [
        { type: 'dory:plugin-result', id: ok.id, result: ok.input },
        { type: 'dory:plugin-result', id: denied.id, result: undefined },
        { type: 'dory:plugin-result', id: cancelled.id, result: undefined },
    ]);
});
