import assert from 'node:assert/strict';
import test from 'node:test';
import { chatTarget } from '../../lib/chat-context/link-target';

const scope = { organizationId: 'org-id', organization: 'dory-team', location: 'https://studio.example.com/dory-team/work', desktop: false };
test('chat addresses use the current organization and keep the referenced version', () => {
    const pinned = { kind: 'knowledge', knowledgeModelId: 'kb', type: 'sources', id: 'rules', sourceVersion: 1, unversionedDocument: false };
    const path = '/org-id/knowledge/kb?tab=documents&file=rules&sourceVersion=1';
    assert.deepEqual(chatTarget(path, scope), pinned);
    assert.deepEqual(chatTarget('https://studio.example.com' + path.replace('org-id', 'dory-team'), scope), pinned);
    assert.deepEqual(chatTarget('dory://open?path=' + encodeURIComponent(path), scope), pinned);
    assert.deepEqual(chatTarget('dory://knowledge/kb/sources/rules?sourceVersion=1', scope), pinned);
    assert.deepEqual(chatTarget('http://127.0.0.1:3196' + path, { ...scope, desktop: true }), pinned);
    assert.deepEqual(chatTarget('dory://evidence/gh', scope), chatTarget('dory://artifacts/gh', scope));
    assert.deepEqual(chatTarget('dory://knowledge/kb/guide', scope), { kind: 'knowledge', knowledgeModelId: 'kb', type: 'guide', id: 'guide' });
    assert.deepEqual(chatTarget('dory://evidence-group/a', { ...scope, report: { id: 'r', revision: 2 } }), { kind: 'report', report: { id: 'r', revision: 2, group: 'a' } });
    assert.deepEqual(chatTarget('/org-id/work?chat=chat1', scope), { kind: 'work', id: 'chat1' });
    assert.deepEqual(chatTarget('/org-id/c1/sql-console?workId=w&tabId=3&sql=select&next=https://site.org', scope), {
        kind: 'page',
        path: '/dory-team/c1/sql-console?workId=w&tabId=3',
    });
    assert.deepEqual(chatTarget('https://github.com/org-id/artifacts/a', scope), { kind: 'external', url: 'https://github.com/org-id/artifacts/a' });
});
test('unavailable chat references never become external links or silently select the latest edition', () => {
    for (const bad of [
        'javascript:alert(1)',
        'data:text/plain,blocked',
        'file:///tmp/db',
        '//example.org',
        'https://evil@example.org',
        '/org-id/knowledge/kb?tab=documents&file=rules&sourceVersion=0',
        '/org-id/reports/r?revision=2&revision=3',
        'dory://evidence-group/shared',
        'dory://open?path=%2F%2Fevil.example',
        'dory://open?path=dory%3A%2F%2Fauth',
        'dory://app-dev?session=1234',
        'dory://evidence/%',
        'dory://artifacts/a/b',
        'dory://evidence/%2F',
        '/other/artifacts/a',
        '/org-id/knowledge/kb?tab=documents&file=guide&sourceVersion=5',
        '/org-id/knowledge/kb?tab=documents&file=id&file=id2',
        'dory://knowledge/kb/queries/id?sourceVersion=3',
        '/org-id/work?chat=a&chat=b',
        '/org-id/../x',
        '/api/chat/session/123',
        '/org-id/reports/r?publication=old',
    ]) {
        assert.equal(chatTarget(bad, scope).kind, 'unavailable', bad);
    }
});
