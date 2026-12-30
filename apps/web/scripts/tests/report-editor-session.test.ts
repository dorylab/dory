import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import { createRequire } from 'node:module';
import { draftIdentity, editorPayload, hasReportEdits, reportDraftQueue, sameEditorCopy, workingView } from '@/lib/work-documents/report-editor-session';

import { reportRetentionFixture } from '../../../../packages/database/scripts/tests/report-retention-fixture';

test('editor synchronizes only its personal copy and saves layout, manual text and accepted changes in a single retryable version', async () => {
    const require = createRequire(import.meta.url);
    const serverOnlyPath = require.resolve('server-only');
    require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
    const { reportWorkingDraftActions } = await import('@/lib/actions/server/domains/report/working-draft');
    const f = await reportRetentionFixture({ seedOwner: true });
    const owner = { organizationId: 'org', userId: 'alice' };
    const context = {
        ...owner,
        access: { permissions: { report: { read: true, write: true }, sql: { read: true, write: false }, connection: { read: true } } },
        services: { db: { workDocuments: f.reports, artifacts: f.catalog, resultSets: f.results } },
    };
    async function action<T>(name: string, input: unknown): Promise<T> {
        const definition = reportWorkingDraftActions.find(item => item.id === 'report.workspace.' + name)!;
        return (await definition.handler(context as never, definition.inputSchema.parse(input) as never)) as T;
    }
    try {
        const created = await f.reports.create({
            ...owner,
            creationKey: 'editor',
            title: 'Original',
            scope: { connectionMode: 'manual', connectionIds: ['selected-source'] },
            content: { markdown: '## Summary\n\nFirst line.', evidence: [], visuals: [], knowledge: [] },
        });
        const document: WorkDocumentView = { ...created, archivedAt: null, updatedAt: created.updatedAt.toISOString(), createdAt: created.createdAt.toISOString() };
        const target = { ...owner, documentId: document.id };
        const open = (editor: string, revision = 1) => action<{ draft: ReportWorkingDraft }>('analysis', { documentId: document.id, revision, editor });
        assert.equal((await open('resume')).draft, null);
        assert.equal(await f.reports.workingDraft({ ...target, baseRevision: 1 }), null);
        const { draft } = await open('open');
        const custom = structuredClone(draft);
        custom.state.content.layouts = { version: 1, defaultLayout: 'slides', slides: [{ id: 'slide-title', breakBefore: true }] };
        assert.equal(workingView(document, custom, true).content.layouts?.defaultLayout, 'slides');
        assert.equal(workingView(document, custom, true, true).content.layouts?.unified, true);
        assert.equal(custom.state.content.layouts.defaultLayout, 'slides');
        const view = workingView(document, draft, true);
        assert.deepEqual(view.content.layouts, draft.state.content.layouts);
        assert.equal(hasReportEdits(document, draft), false);
        view.title = 'New title';
        view.content = { ...view.content, body: '## Summary\n\nReviewed paragraph.', layouts: { version: 1, defaultLayout: 'dashboard', unified: true } };
        const input = editorPayload(draft, view, false);
        const copy = await action<ReportWorkingDraft>('saveDraft', input);
        assert.equal(copy.state.content.layouts?.unified, true);
        assert.equal(copy.state.title, 'New title');
        assert.equal(sameEditorCopy(view, copy), true);
        assert.equal(sameEditorCopy({ ...view, title: 'Another edit' }, copy), false);
        assert.equal(hasReportEdits(document, copy), true);
        assert.equal((await f.reports.get(target)).title, 'Original');
        assert.equal((await open('resume')).draft.id, copy.id);
        assert.equal((await f.reports.versions(target)).length, 1);
        await assert.rejects(action('saveDraft', input), /changed/);
        await assert.rejects(action('saveDraft', { ...editorPayload(copy, view, false), draftId: 'unrelated' }), /draft changed/);
        const next = await f.reports.saveWorkingDraft({
            ...target,
            baseRevision: 1,
            revision: 1,
            expectedDraftRevision: copy.revision,
            state: { ...copy.state, content: { ...copy.state.content, body: copy.state.content.body + '\n\nAdded from chat.' }, proseNeedsReview: true },
        });
        await assert.rejects(action('saveVersion', { ...draftIdentity(next), requestId: randomUUID() }), /Review/);
        const reviewed = await action<ReportWorkingDraft>('saveDraft', editorPayload(next, workingView(document, next, true), true));
        assert.equal(reviewed.state.proseNeedsReview, false);
        const request = { ...draftIdentity(reviewed), requestId: randomUUID() };
        const previousConversion = process.env.DORY_UNIFIED_REPORT_CONVERSION;
        try {
            process.env.DORY_UNIFIED_REPORT_CONVERSION = '0';
            await assert.rejects(action('saveVersion', request), /paused/);
            assert.equal((await f.reports.versions(target)).length, 1);
        } finally {
            if (previousConversion === undefined) delete process.env.DORY_UNIFIED_REPORT_CONVERSION;
            else process.env.DORY_UNIFIED_REPORT_CONVERSION = previousConversion;
        }
        const saved = await action<WorkDocumentView>('saveVersion', request);
        assert.deepEqual(saved.scope.connectionIds, ['selected-source']);
        const retry = await action<WorkDocumentView>('saveVersion', request);
        assert.equal(retry.revision, saved.revision);
        assert.equal(saved.title, 'New title');
        assert.match(saved.content.body!, /Reviewed paragraph[\s\S]*Added from chat/);
        assert.equal((await f.reports.versions(target)).length, 2);
        await assert.rejects(open('open', 1), /Historical snapshots/);
        const reopened = (await open('resume', saved.revision)).draft;
        assert.equal(reopened.id, draft.id);
        assert.equal(hasReportEdits(saved, reopened), false);
        const changed = await action<ReportWorkingDraft>('saveDraft', editorPayload(reopened, { ...saved, title: 'Discard me' }, false));
        const discarded = await action<ReportWorkingDraft>('saveDraft', editorPayload(changed, saved, false, true));
        assert.equal(discarded.state.title, saved.title);
        assert.equal((await f.reports.versions(target)).length, 2);
        await f.reports.rename({ ...target, title: 'Other window', expectedRevision: saved.revision });
        await assert.rejects(action('saveDraft', editorPayload(discarded, saved, false)), /changed/);
        assert.equal((await f.reports.workingDraft({ ...target, baseRevision: 1 }))?.state.title, 'New title');
    } finally {
        await f.close();
    }
});

test('a failed autosave does not race or permanently block a later retry', async () => {
    const enqueue = reportDraftQueue();
    const order: string[] = [];
    const first = enqueue(async () => {
        order.push('sync');
        await Promise.resolve();
        order.push('error');
        throw new Error('network');
    });
    const second = enqueue(async () => {
        order.push('retry');
        return 4;
    });
    await assert.rejects(first, /network/);
    assert.equal(await second, 4);
    assert.deepEqual(order, ['sync', 'error', 'retry']);
});
