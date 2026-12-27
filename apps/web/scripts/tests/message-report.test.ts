import assert from 'node:assert/strict';
import test from 'node:test';
import type { UIMessage } from 'ai';
import { hasReportVersion, messageReportReference, unpublishedReportLink } from '@/lib/chat-context/message-report';

const original = { id: 'r', revision: 4, version: 2, status: 'ready' as const, archivedAt: null };
const user: UIMessage = { id: 'u', role: 'user', parts: [] };
const partial = { status: 'partial', canContinue: true, completed: ['query'], unfinished: ['REPORT_NOT_SAVED'], report: { documentId: 'r', saved: false } };
const failed: UIMessage = { id: 'answer', role: 'assistant', parts: [], metadata: { reportDocumentId: 'r', reportSave: { status: 'failed' }, completion: partial } };

test('a failed first report has no link or preserved-report claim even after loading history', () => {
    const thread = [user, failed];
    assert.equal(messageReportReference(failed, thread, []), undefined);
    assert.equal(messageReportReference(failed, thread, [{ ...original, id: 'unrelated' }]), undefined);
    const draft = { ...original, version: 0, status: 'draft' as const };
    assert.equal(hasReportVersion(draft), false);
    assert.equal(hasReportVersion({ ...draft, version: undefined }), false);
    assert.equal(messageReportReference(failed, thread, [draft]), undefined);
    assert.equal(hasReportVersion({ ...original, archivedAt: 'yesterday' }), false);
    assert.equal(partial.canContinue, true);
});

test('a failed edit opens a saved version instead of a staged revision, including across Work sessions', () => {
    const update = {
        ...failed,
        metadata: { reportRevision: 9, reportDocumentId: 'r', reportSave: { status: 'failed' }, completion: { ...partial, report: { ...partial.report, revision: 9 } } },
    };
    assert.deepEqual(messageReportReference(update, [user, update], [original]), { id: 'r', revision: 4 });
    const prompt = { ...user, metadata: { references: [{ kind: 'report', id: 'r', revision: 3 }] } };
    assert.deepEqual(messageReportReference(update, [prompt, update], []), { id: 'r', revision: 3 });
    assert.deepEqual(messageReportReference(update, [prompt, update], [original]), { id: 'r', revision: 3 });
    assert.equal(messageReportReference(update, [user, update], []), undefined);
});

test('saved reports keep their revision and a prior successful answer can back a failed update', () => {
    const saved = { ...failed, id: 'saved', metadata: { completion: { ...partial, status: 'completed', report: { documentId: 'r', revision: 2, saved: true } } } };
    assert.deepEqual(messageReportReference(saved, [user, saved], [original]), { id: 'r', revision: 2 });
    assert.deepEqual(messageReportReference(failed, [user, saved, user, failed], []), { id: 'r', revision: 2 });
    assert.equal(messageReportReference(failed, [user, failed, saved], []), undefined);
    assert.equal(hasReportVersion({ ...original, status: 'draft' }), true);
});

test('draft references in prose are inert without disabling other sources', () => {
    const blocked = (href: string) => unpublishedReportLink(href, 'r', 'my-team', 'org');
    assert.ok(blocked('dory://reports/r?revision=3'));
    assert.ok(blocked('/org/reports/r'));
    assert.ok(blocked('/my-team/work?document=r'));
    assert.ok(blocked('dory://evidence-group/one'));
    assert.equal(blocked('dory://reports/ready'), false);
    assert.equal(blocked('dory://artifacts/r'), false);
    assert.equal(blocked('https://example.org/other'), false);
});
