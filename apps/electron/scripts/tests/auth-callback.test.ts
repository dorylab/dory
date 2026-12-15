import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('preload delivers cold-start and live auth links once across React subscriptions', async t => {
    const require = createRequire(import.meta.url);
    const path = require.resolve('electron');
    const original = require.cache[path];
    const ipcRenderer = Object.assign(new EventEmitter(), { send() {} });
    const bridges: { authBridge?: { onCallback(callback: (url: string) => void): () => void } } = {};
    const electron = new Module(path);
    electron.exports = {
        ipcRenderer,
        contextBridge: {
            exposeInMainWorld(key: string, bridge: object) {
                Object.assign(bridges, { [key]: bridge });
            },
        },
    };
    electron.loaded = true;
    require.cache[path] = electron;
    t.after(() => {
        if (original) require.cache[path] = original;
        else delete require.cache[path];
    });

    await import('../../preload.cjs');
    const { authBridge } = bridges;
    assert.ok(authBridge);
    const delivered: string[] = [];
    const subscribe = () => authBridge.onCallback(url => delivered.push(url));
    const cold = 'dory://auth-complete?ticket=cold';
    const live = 'dory://auth-complete?ticket=live';
    const reset = 'dory://reset-password?token=reset';
    ipcRenderer.emit('auth:callback', null, cold);
    const unsubscribe = subscribe();
    assert.deepEqual(delivered, [cold]);
    unsubscribe();
    const stop = subscribe();
    ipcRenderer.emit('auth:callback', null, live);
    assert.deepEqual(delivered, [cold, live]);
    stop();
    ipcRenderer.emit('auth:callback', null, reset);
    subscribe();
    assert.deepEqual(delivered, [cold, live, reset]);
    assert.equal(ipcRenderer.listenerCount('auth:callback'), 1);
});
