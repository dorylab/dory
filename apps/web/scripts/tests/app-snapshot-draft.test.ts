import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreSnapshotDraft, snapshotIdentity } from '../../lib/apps/snapshot-draft';
import { manifestSchema, type AppSession } from '@getdory/app-protocol';
import composed from '../../../../tests/fixtures/apps/memory/dory.composed.manifest.json';

const images = { table: 'images', version: 4 };
const previous = { tabId: 'a', content: 'SELECT count(*) FROM images', sources: [images], output: [[5000]], userId: 'old' };
const draft = {
    tabs: [previous, { ...previous, tabId: 'b', sources: [{ table: 'images', version: 1 }], output: [[4900]] }],
    id: 'a',
    filter: 'im',
    limit: 100,
    expansion: new Map([['images', false]]),
    history: ['SELECT count(*) FROM images'],
};

test('changing pages and rotating the driver retains tabs, drafts and results without switching snapshots', () => {
    const result = restoreSnapshotDraft(draft, 'new', { table: 'categories' }, false, () => assert.fail());
    assert.deepEqual(result, { ...draft, tabs: draft.tabs.map(tab => ({ ...tab, userId: 'new' })) });
    assert.equal(previous.userId, 'old');
});

test('snapshot handoffs reuse matching tabs or append a fresh tab without overwriting older results', () => {
    const first = restoreSnapshotDraft(draft, 'new', { table: 'images', version: 1 }, true, () => assert.fail());
    assert.equal(first.id, 'b');
    const source = { table: 'images', version: 2 };
    const next = restoreSnapshotDraft(first, 'new', source, true, () => ({ ...previous, tabId: 'c', sources: [source], output: [] }));
    assert.equal(next.id, 'c');
    assert.deepEqual(
        next.tabs.map(tab => tab.output),
        [[[5000]], [[4900]], []],
    );
    assert.equal(draft.tabs.length, 2);
});

test('a reconfigured connection, a different app or a different connection cannot inherit results', () => {
    const manifest = manifestSchema.parse(composed);
    const session: AppSession = {
        manifest,
        origin: '',
        sessionId: 'old',
        methods: [],
        capabilities: [],
        connection: { id: 'app_1', name: 'demo', driverId: 'notes', appId: manifest.id, appName: manifest.name, configVersion: 1 },
    };
    const key = snapshotIdentity(session);
    assert.equal(snapshotIdentity({ ...session, sessionId: 'next' }), key);
    assert.notEqual(snapshotIdentity({ ...session, connection: { ...session.connection, id: 'app_2' } }), key);
    assert.notEqual(snapshotIdentity({ ...session, connection: { ...session.connection, configVersion: 2 } }), key);
    assert.notEqual(snapshotIdentity({ ...session, manifest: { ...manifest, version: manifest.version + '-rc' } }), key);
});
