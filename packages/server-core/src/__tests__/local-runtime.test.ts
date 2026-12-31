import { claimRuntimeLock } from '@dory/shared/utils/local-runtime';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
    DORY_LOCAL_RUNTIME_LOCK_FILE,
    DORY_LOCAL_RUNTIME_PROTOCOL_VERSION,
    DORY_LOCAL_RUNTIME_STATE_FILE,
    probeDoryLocalRuntime,
    readDoryLocalRuntimeState,
    resolveDoryLocalRuntimePaths,
    type DoryLocalRuntimeState,
} from '../local-runtime';

test('local runtime paths live under the selected user data dir', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dory-runtime-paths-'));
    try {
        const paths = resolveDoryLocalRuntimePaths({ profile: 'headless', userDataDir: dir });
        assert.equal(paths.statePath, path.join(dir, DORY_LOCAL_RUNTIME_STATE_FILE));
        assert.equal(paths.lockPath, path.join(dir, DORY_LOCAL_RUNTIME_LOCK_FILE));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('reads valid local runtime state and rejects unreachable runtime probe', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dory-runtime-state-'));
    try {
        const state: DoryLocalRuntimeState = {
            version: 1,
            protocolVersion: DORY_LOCAL_RUNTIME_PROTOCOL_VERSION,
            pid: 123,
            baseUrl: 'http://127.0.0.1:9',
            secret: 'secret',
            profile: 'headless',
            dbType: 'pglite',
            userDataDir: dir,
            pglitePath: path.join(dir, 'data', 'database'),
            startedAt: new Date(0).toISOString(),
        };
        writeFileSync(path.join(dir, DORY_LOCAL_RUNTIME_STATE_FILE), JSON.stringify(state));

        assert.deepEqual(await readDoryLocalRuntimeState({ profile: 'headless', userDataDir: dir }), state);
        assert.equal(await probeDoryLocalRuntime(state), false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('clients refuse pre-privacy services without disrupting a running owner or deleting its lock', async t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dory-runtime-live-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const paths = resolveDoryLocalRuntimePaths({ profile: 'headless', userDataDir: dir });
    const state: DoryLocalRuntimeState = {
        version: 1,
        protocolVersion: DORY_LOCAL_RUNTIME_PROTOCOL_VERSION,
        pid: process.pid,
        baseUrl: 'http://127.0.0.1:9999',
        secret: 'private-runtime-secret',
        profile: 'headless',
        dbType: 'pglite',
        userDataDir: dir,
        startedAt: new Date(0).toISOString(),
    };
    const release = claimRuntimeLock(paths);
    writeFileSync(paths.statePath, JSON.stringify(state));
    const lock = readFileSync(paths.lockPath);
    let privacy: number | undefined;
    let healthy = true;
    t.mock.method(globalThis, 'fetch', async (_url: string, params: RequestInit) => {
        assert.equal(new Headers(params.headers).get('x-dory-runtime-secret'), state.secret);
        return Response.json({ ok: healthy, protocolVersion: 1, aiUsagePrivacy: privacy });
    });
    await assert.rejects(probeDoryLocalRuntime(state), /restart/);
    privacy = 1;
    assert.equal(await probeDoryLocalRuntime(state), true);
    healthy = false;
    assert.equal(await probeDoryLocalRuntime(state), false);
    assert.throws(() => claimRuntimeLock(paths), /already running/);
    assert.deepEqual(await readDoryLocalRuntimeState({ profile: 'headless', userDataDir: dir }), state);
    rmSync(paths.statePath);
    assert.throws(() => claimRuntimeLock(paths), /already running/);
    assert.deepEqual(readFileSync(paths.lockPath), lock);
    release();
    assert.equal(existsSync(paths.lockPath), false);
});

test('a partially written lock is preserved and a confirmed stale owner can be replaced', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dory-runtime-stale-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const paths = resolveDoryLocalRuntimePaths({ profile: 'headless', userDataDir: dir });
    writeFileSync(paths.lockPath, '');
    assert.throws(() => claimRuntimeLock(paths), /already running/);
    assert.equal(readFileSync(paths.lockPath, 'utf8'), '');
    writeFileSync(paths.lockPath, JSON.stringify({ pid: 2147483647 }));
    const release = claimRuntimeLock(paths);
    assert.equal(JSON.parse(readFileSync(paths.lockPath, 'utf8')).pid, process.pid);
    release();
    release();
    assert.equal(existsSync(paths.lockPath), false);
});
