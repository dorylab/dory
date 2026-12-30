import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import { editableReport } from './report-core';
import { toUnifiedReport } from './report-layout';
import { canonicalValue } from './workspace-presentation';

export function needsLayoutConfirmation(layouts: WorkDocumentView['content']['layouts']) {
    return Boolean(layouts && !layouts.unified && (layouts.dashboard?.length || layouts.slides?.length || layouts.document?.length));
}

export function workingView(document: WorkDocumentView, draft: ReportWorkingDraft, unified: boolean, confirmed = false) {
    const content = editableReport(draft.state.content);
    // Plain documents stay in their original layout for text and component
    // edits. Only an explicit conversion or a layout change should reflow them.
    const convert = unified && confirmed;
    return { ...document, revision: draft.expectedReportRevision, title: draft.state.title, content: convert ? toUnifiedReport(content) : content };
}

// Ignore server timestamps, transient candidates and SQL tabs. They do not constitute report edits.
export function hasReportEdits(document: WorkDocumentView, draft: ReportWorkingDraft) {
    if (draft.state.proseNeedsReview || document.title !== draft.state.title) return true;
    const subset = (value: WorkDocumentView['content']) => {
        const { body, visuals, evidenceGroups, layouts } = editableReport(value);
        return { body, visuals, evidenceGroups: evidenceGroups ?? [], layouts };
    };
    return canonicalValue(subset(document.content)) !== canonicalValue(subset(draft.state.content));
}

export function draftIdentity(draft: ReportWorkingDraft) {
    return { documentId: draft.documentId, draftId: draft.id, baseRevision: draft.baseRevision, expectedDraftRevision: draft.revision };
}

/** The server may have committed a sync just before this window reloaded. Compare authored fields
 * only. Snapshots and the reconciled text anchors are derived on the server. */
export function sameEditorCopy(view: WorkDocumentView, draft: ReportWorkingDraft) {
    if (view.id !== draft.documentId || view.revision !== draft.expectedReportRevision || view.title !== draft.state.title) return false;
    function authored(content: WorkDocumentView['content']) {
        const { body, layouts, visuals, evidenceGroups } = editableReport(content);
        return canonicalValue({
            body,
            layouts: layouts && { ...layouts, textBlocks: undefined },
            visuals: visuals.map(({ chartData: _data, ...item }) => item),
            evidenceGroups: (evidenceGroups ?? []).map(({ id, references }) => ({ id, references })),
        });
    }
    return authored(view.content) === authored(draft.state.content);
}

export function editorPayload(draft: ReportWorkingDraft, snapshot: WorkDocumentView, reviewed: boolean, discard = false) {
    const content = snapshot.content;
    return {
        ...draftIdentity(draft),
        editor: discard ? 'discard' : 'sync',
        title: snapshot.title,
        body: content.body ?? content.markdown,
        layouts: content.layouts,
        visuals: content.visuals.map(({ chartData: _data, ...visual }) => visual),
        evidenceGroups: content.evidenceGroups?.map(({ id, references }) => ({ id, references })),
        reviewedEvidenceGroupIds: content.reviewedEvidenceGroupIds,
        proseReviewed: reviewed,
        // Only the SQL workspace can change tabs. The editor action preserves them server-side.
        tabs: [],
        activeTabId: null,
    };
}

/** Explicit transitions drain any autosave running for this editor before observing its revision. */
export function reportDraftQueue() {
    let pending: Promise<unknown> = Promise.resolve();
    return function enqueue<T>(operation: () => Promise<T>) {
        const next = pending.then(operation, operation);
        pending = next;
        return next;
    };
}
