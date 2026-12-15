import assert from 'node:assert/strict';
import test from 'node:test';
import { pickEntries } from '../src/manager/catalog.ts';

test('mixed host API releases use the same newest compatible entry for media, listing, activation and recovery', () => {
    const target = process.platform === 'linux' ? 'server' : 'desktop';
    const base = { id: 'test.inspector', version: '0.1.0', platform: process.platform, arch: process.arch, hostApi: 1 };
    const current = { ...base, hostApi: 2, version: '0.2.0' };
    const unsupported = { ...current, hostApi: 3, version: '1.0.0' };
    const foreign = { ...current, platform: 'other', version: '2.0.0' };
    for (const entries of [
        [base, current, unsupported, foreign],
        [current, foreign, unsupported, base],
        [{ ...base, version: current.version }, current],
    ]) {
        assert.deepEqual(pickEntries(entries, target), [current]);
    }
});
