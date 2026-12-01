import assert from 'node:assert/strict';
import test from 'node:test';
import { translate } from '@dory/i18n/translate';
import { pathAncestors, selectionIndex, selectionShrank, toggleSelection, wholeFolder, type SyncEntry } from '@dory/shared/utils/knowledge-sync-selection';
import { readLocalSnapshot, type LocalTree } from '../../app/(app)/[organization]/knowledge/local-folder';

test('local sync reads content only for included files, including future siblings and nested exceptions', async () => {
    const file = (id: string): SyncEntry => ({ id, name: id.split('/').pop()!, kind: 'file' });
    const folder = (id: string): SyncEntry => ({ ...file(id), kind: 'folder' });
    const excluded = folder('drafts');
    const single = file('drafts/public.md');
    const rules = toggleSelection(toggleSelection(wholeFolder, excluded, [''], false), single, pathAncestors(single.id), true);
    const read: string[] = [];
    const listed: string[] = [];
    const children = new Map<string, SyncEntry[]>([
        ['', [excluded, file('future.md')]],
        ['drafts', [single, folder('drafts/private'), file('drafts/future.md')]],
    ]);
    const tree: LocalTree = {
        name: 'root',
        list: async parent => {
            listed.push(parent);
            return children.get(parent)!;
        },
        file: async path => {
            read.push(path);
            return new File(['# test'], path);
        },
    };
    const snapshot = await readLocalSnapshot(tree, rules, key => translate('en', `Knowledge.Connections.${key}`));
    assert.deepEqual(read, ['future.md', 'drafts/public.md']);
    assert.deepEqual(listed, ['', 'drafts']);
    assert.deepEqual(snapshot.directories, ['drafts']);
    assert.equal(selectionShrank(wholeFolder, rules), true);
    assert.equal(selectionShrank(rules, wholeFolder), false);
    assert.deepEqual(toggleSelection(rules, excluded, [''], true), wholeFolder);
    const fileOnly = selectionIndex(toggleSelection([], single, pathAncestors(single.id), true));
    assert.equal(fileOnly.included(single.id, pathAncestors(single.id), 'folder'), false);
    assert.equal(fileOnly.included(single.id + '/child.md', pathAncestors(single.id + '/child.md'), 'file'), false);
});
