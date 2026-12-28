import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

import { bindLanceAgent } from '../../main/lance-ipc.js';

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
    bindLanceAgent(child, async (user, org, input) => {
        count++;
        if (user !== 'u' || org !== 'org') throw Error('private native detail');
        return input;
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
    bindLanceAgent(child, async (_user, _org, _input, signal) => {
        signals.push(signal);
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        return 'private result';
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

test('Studio requests use a separate private channel and only return results for the current actor', async () => {
    const { child, replies, request } = standIn();
    const input = { kind: 'sources' };
    const msg = { ...request(), type: 'dory:studio-request', input };
    bindLanceAgent(
        child,
        async () => assert.fail('unexpected Lance request'),
        async (user, org, value) => {
            if (user !== 'u' || org !== 'org') throw Error('private detail');
            return value;
        },
    );
    child.emit('message', msg);
    child.emit('message', { ...msg, id: randomUUID(), userId: 'other' });
    await setImmediate();
    assert.deepEqual(replies[0], { type: 'dory:studio-result', id: msg.id, result: input });
    assert.equal(replies.length, 2);
    assert.equal(JSON.stringify(replies[1]).includes('private'), false);
});
