import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DesktopAppStore } from '../../src/desktop-apps';

test('Desktop remote app bindings keep the encrypted credential private and isolate the user and organization', async t => {
    const root = await mkdtemp(join(tmpdir(), 'remote-desktop-app-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new DesktopAppStore(root, 'operator', 'team-a');
    const input = { appId: 'local.remote', driverId: 'remote', appName: 'Remote', name: 'Warehouse' };
    const location = { endpoint: 'https://example.test', username: 'operator' };
    const saved = store.save(input, { location, encrypted: 'ciphertext' });
    const reopened = new DesktopAppStore(root, 'operator', 'team-a');
    assert.deepEqual(reopened.list(), [saved]);
    assert.deepEqual(saved.remote, location);
    assert.doesNotMatch(JSON.stringify(saved), /ciphertext/);
    assert.equal(reopened.resolve(saved.id).remoteSecret, 'ciphertext');
    assert.throws(() => new DesktopAppStore(root, 'operator', 'team-b').resolve(saved.id), /CONNECTION_MISSING/);
    assert.throws(() => new DesktopAppStore(root, 'reader', 'team-a').resolve(saved.id), /CONNECTION_MISSING/);
    const edited = reopened.save(input, { location, encrypted: 'replacement' }, saved.id, saved.configVersion);
    assert.throws(() => store.save(input, { location, encrypted: 'stale' }, saved.id, saved.configVersion), /CONFLICT/);
    assert.equal(store.resolve(edited.id).remoteSecret, 'replacement');
    reopened.remove(edited.id);
    assert.deepEqual(store.list(), []);
});
