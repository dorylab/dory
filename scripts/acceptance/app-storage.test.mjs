// Run with node --import tsx --test scripts/acceptance/app-storage.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DesktopAppStore, profileKey } from '@dory/database/desktop-apps';

const app = { appId: 'dory.sample-notes', appName: 'Sample Notes', driverId: 'notes', name: 'Local notes' };
const position = { table: 'notes', scroll: 82, filters: { pinned: true } };
const owner = 'user/../one';
const team = 'org/../one';

function fixture(t) {
    const root = mkdtempSync(path.join(tmpdir(), 'dory-app-store-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const directory = path.join(root, 'User data 私有');
    mkdirSync(directory);
    writeFileSync(path.join(directory, 'notes.db'), 'original contents');
    const open = (user = owner, org = team) => new DesktopAppStore(root, user, org);
    const file = path.join(root, 'connections', profileKey(owner), profileKey(team) + '.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    return { store: open(), open, root, directory, file, read };
}

test('private profile files keep local configuration out of the renderer connection list', t => {
    const { store, open, directory, file, read } = fixture(t);
    assert.match(profileKey(owner), /^[a-f0-9]{64}$/);
    assert.match(profileKey(team), /^[a-f0-9]{64}$/);
    const connection = store.save({ ...app, directory, configRef: 'untrusted' }, directory);
    assert.match(connection.id, /^app_[a-f0-9-]+$/);
    assert.deepEqual(connection, { ...app, id: connection.id, configVersion: 1 });
    assert.deepEqual(open().list(), [connection]);
    assert.deepEqual(open().resolve(connection.id), { connection, directory });
    const { connections, directories } = read();
    const [record] = connections;
    assert.equal(record.userId, owner);
    assert.equal(record.organizationId, team);
    assert.ok(record.configRef && record.configRef !== 'untrusted');
    assert.deepEqual(directories, { [record.configRef]: directory });
    assert.ok(!JSON.stringify(record).includes(directory));
    if (process.platform !== 'win32') {
        assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
        assert.equal(statSync(file).mode & 0o777, 0o600);
    }
});

test('no implicit user or organization and no cross-scope access through a known ID', t => {
    const { store, open, directory } = fixture(t);
    assert.throws(() => open('', team), /FORBIDDEN/);
    assert.throws(() => open(owner, ''), /FORBIDDEN/);
    const { id } = store.save(app, directory);
    store.state(id, 'notes', position);
    for (const other of [open('other-user', team), open(owner, 'other-team')]) {
        assert.deepEqual(other.list(), []);
        assert.throws(() => other.resolve(id), /CONNECTION_MISSING/);
        assert.throws(() => other.state(id, 'notes'), /CONNECTION_MISSING/);
        assert.throws(() => other.state(id, 'notes', {}), /CONNECTION_MISSING/);
        assert.throws(() => other.save(app, directory, id), /CONNECTION_MISSING/);
        assert.throws(() => other.remove(id), /CONNECTION_MISSING/);
        assert.deepEqual(other.list(), []);
    }
    assert.deepEqual(open().state(id, 'notes'), position);
});

test('a profile file containing foreign records fails closed', t => {
    const { store, file, directory, read } = fixture(t);
    const { id } = store.save(app, directory);
    store.save(app, directory);
    const original = read();
    for (const key of ['userId', 'organizationId']) {
        const forged = structuredClone(original);
        forged.connections[1][key] = 'different-owner';
        writeFileSync(file, JSON.stringify(forged));
        assert.throws(() => store.list(), /FORBIDDEN/);
        assert.throws(() => store.resolve(id), /FORBIDDEN/);
        assert.throws(() => store.remove(id), /FORBIDDEN/);
        assert.deepEqual(read(), forged);
    }
});

test('restart retains view state per connection and view, ignoring an interrupted write', t => {
    const { store, open, file, directory } = fixture(t);
    const first = store.save(app, directory);
    const second = store.save(app, directory);
    store.state(first.id, 'notes', position);
    store.state(first.id, 'history', { version: 5 });
    store.state(second.id, 'notes', { table: 'other' });
    writeFileSync(file + '.interrupted.tmp', '{"connections":[');
    const restarted = open();
    assert.deepEqual(restarted.state(first.id, 'notes'), position);
    assert.deepEqual(restarted.state(first.id, 'history'), { version: 5 });
    assert.deepEqual(restarted.state(second.id, 'notes'), { table: 'other' });
    assert.deepEqual(restarted.state(second.id, 'history'), {});
    restarted.state(first.id, 'notes', {});
    assert.deepEqual(open().state(first.id, 'notes'), {});
    assert.deepEqual(open().state(first.id, 'history'), { version: 5 });
});

test('relocation preserves identity, advances configuration and clears only stale view state', t => {
    const { store, open, root, directory, read } = fixture(t);
    const first = store.save(app, directory);
    const second = store.save(app, root);
    store.state(first.id, 'notes', position);
    store.state(second.id, 'notes', position);
    const previous = read();
    const moved = path.join(root, 'Moved');
    renameSync(directory, moved);
    for (const patch of [{ appId: 'other.reader' }, { driverId: 'other' }]) {
        assert.throws(() => store.save({ ...app, ...patch }, moved, first.id), /FORBIDDEN/);
        assert.deepEqual(read(), previous);
    }
    const updated = store.save({ ...app, name: 'Moved notes' }, moved, first.id);
    assert.deepEqual(updated, { ...first, name: 'Moved notes', configVersion: 2 });
    const reopened = open();
    assert.deepEqual(reopened.resolve(first.id), { connection: updated, directory: moved });
    assert.deepEqual(reopened.resolve(second.id), { connection: second, directory: root });
    assert.deepEqual(reopened.state(first.id, 'notes'), {});
    assert.deepEqual(reopened.state(second.id, 'notes'), position);
    assert.equal(read().connections[0].configRef, previous.connections[0].configRef);
    assert.ok(!Object.values(read().directories).includes(directory));
    assert.equal(readFileSync(path.join(moved, 'notes.db'), 'utf8'), 'original contents');
});

test('invalid replacement paths leave the previous configuration and view intact', t => {
    const { store, directory, read } = fixture(t);
    const { id } = store.save(app, directory);
    store.state(id, 'notes', position);
    const previous = read();
    for (const invalid of ['', '../outside', null, directory + '\0suffix']) {
        assert.throws(() => store.save(app, invalid, id), /INVALID_DIRECTORY/);
        assert.deepEqual(read(), previous);
    }
});

test('a missing or invalid configuration reference never resolves a directory', t => {
    const { store, directory, file, read } = fixture(t);
    const { id } = store.save(app, directory);
    const data = read();
    const ref = data.connections[0].configRef;
    for (const value of [undefined, 'relative/path', null]) {
        data.directories[ref] = value;
        writeFileSync(file, JSON.stringify(data));
        assert.throws(() => store.resolve(id), /INVALID_DIRECTORY/);
    }
});

test('removal drops only its own configuration and never deletes shared user data', t => {
    const { store, open, directory, read } = fixture(t);
    const first = store.save(app, directory);
    const second = store.save(app, directory);
    const [a, b] = read().connections;
    assert.notEqual(a.configRef, b.configRef);
    store.state(first.id, 'notes', position);
    store.remove(first.id);
    assert.deepEqual(read().directories, { [b.configRef]: directory });
    assert.deepEqual(open().list(), [second]);
    assert.throws(() => open().state(first.id, 'notes'), /CONNECTION_MISSING/);
    assert.equal(open().resolve(second.id).directory, directory);
    store.remove(second.id);
    assert.deepEqual(read(), { connections: [], directories: {} });
    assert.equal(readFileSync(path.join(directory, 'notes.db'), 'utf8'), 'original contents');
});

test('sealed remote credentials stay out of connections and are deleted with the profile entry', t => {
    const { store, open, read } = fixture(t);
    const sealed = 'opaque-ciphertext';
    const connection = store.save(app, { sealed });
    assert.deepEqual(open().resolve(connection.id), { connection, sealed });
    assert.ok(!JSON.stringify(store.list()).includes(sealed));
    assert.deepEqual(read().directories, {});
    assert.throws(() => store.save(app, { sealed: '' }, connection.id), /INVALID_DIRECTORY/);
    store.remove(connection.id);
    assert.deepEqual(read().remotes, {});
});

test('standalone sessions retain private snapshots and view state without creating connections', t => {
    const { store, open, directory } = fixture(t);
    const folder = store.standaloneDirectory(app.appId);
    writeFileSync(path.join(folder, 'snapshot.json'), 'saved');
    store.standaloneState(app.appId, 'home', position);
    assert.deepEqual(open().list(), []);
    assert.deepEqual(open().standaloneState(app.appId, 'home'), position);
    assert.deepEqual(open().standaloneState(app.appId, 'history'), {});
    assert.equal(readFileSync(path.join(open().standaloneDirectory(app.appId), 'snapshot.json'), 'utf8'), 'saved');
    for (const other of [open('another'), open(owner, 'another')]) {
        assert.notEqual(other.standaloneDirectory(app.appId), folder);
        assert.deepEqual(other.standaloneState(app.appId, 'home'), {});
    }
    assert.notEqual(store.standaloneDirectory('local.other'), folder);
    const connection = store.save(app, directory);
    assert.deepEqual(store.state(connection.id, 'home'), {});
    store.remove(connection.id);
    assert.deepEqual(open().standaloneState(app.appId, 'home'), position);
});

test('metadata edits preserve directory, private bindings and view state across restarts', t => {
    const { store, directory, open } = fixture(t);
    const saved = store.save({ ...app, environment: 'dev', tags: 'blue' }, directory);
    const { id } = saved;
    store.state(id, 'notes', position);
    const edited = open().updateMetadata({ ...saved, environment: 'prod', tags: 'green' });
    assert.equal(edited.configVersion, 2);
    assert.equal(open().list()[0].environment, 'prod');
    assert.equal(open().list()[0].tags, 'green');
    assert.equal(open().resolve(id).directory, directory);
    assert.deepEqual(open().state(id, 'notes'), position);
    assert.throws(() => store.updateMetadata(saved), /CONFLICT/);
    assert.throws(() => store.updateMetadata({ ...edited, appId: 'other.app' }), /FORBIDDEN/);
    assert.throws(() => store.updateMetadata({ ...edited, tags: 'invalid' }), /INVALID_REQUEST/);
    assert.throws(() => store.updateMetadata({ ...edited, environment: 'invalid' }), /INVALID_REQUEST/);
    assert.throws(() => open('other').updateMetadata(edited), /CONNECTION_MISSING/);
    const cleared = store.updateMetadata({ ...edited, environment: null, tags: null });
    assert.equal(cleared.environment, undefined);
    assert.equal(cleared.tags, undefined);
    assert.equal(open().list()[0].tags, undefined);
    const remote = store.save(app, { sealed: 'secret' });
    store.updateMetadata({ ...remote, tags: 'purple' });
    assert.equal(open().resolve(remote.id).sealed, 'secret');
    assert.doesNotMatch(JSON.stringify(open().list()), /secret/);
});
