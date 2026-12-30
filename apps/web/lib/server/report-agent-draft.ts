import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import type { ReportWorkingState } from '@dory/shared/types/report-workspace';

import { initialWorkingState, materializeWorkingContent, reconcileReportSources, upgradeWorkingState } from '@/lib/work-documents/working-draft';
import { withReportCanvas } from '@/lib/work-documents/report-canvas';

type Owner = { organizationId: string; userId: string };
export type DraftPointer = { id: string; baseRevision: number; revision: number };

/** Resolve only the caller's active draft. A pointer from a previous version or another editor is never silently rebased. */
export async function workingReport(db: DBService, owner: Owner, saved: Awaited<ReturnType<DBService['workDocuments']['get']>>, pointer?: DraftPointer) {
    const target = { ...owner, documentId: saved.id };
    if (saved.archivedAt) throw new DatabaseError('Report unavailable.', 404);
    const initial = initialWorkingState(saved.title, saved.content);
    const draft = pointer
        ? await db.workDocuments.workingDraft({ ...target, baseRevision: pointer.baseRevision })
        : await db.workDocuments.initializeWorkingDraft({
              requireCurrent: true,
              ...target,
              baseRevision: saved.revision,
              state: { ...initial, baseline: { revision: saved.revision, version: saved.version, title: saved.title, content: initial.content } },
          });
    if (!draft || draft.expectedReportRevision !== saved.revision || (pointer && (draft.id !== pointer.id || draft.revision !== pointer.revision))) {
        throw new DatabaseError('Report draft changed. Reopen the latest draft.', 409);
    }
    const state = upgradeWorkingState(draft, saved.content);
    const content = materializeWorkingContent(state, draft.results);
    if (content.diagnostics?.length) throw new DatabaseError('Fix the report syntax before adding content.', 409);
    return { draft, document: { ...saved, title: state.title, content } };
}

/** Keep SQL history and pending candidates. A newly introduced source gets a tab without rerunning SQL. */
export function mergeReportDraftContent(state: ReportWorkingState, content: WorkDocumentContent, title: string): ReportWorkingState {
    const prior = withReportCanvas(state);
    const next = withReportCanvas({
        ...state,
        ...reconcileReportSources(state, content),
        title,
        bindingVersion: 2,
        content: { ...content, agentWrite: undefined },
    });
    next.canvas.undo = { content: state.content, blocks: prior.canvas.blocks, proseNeedsReview: state.proseNeedsReview, title: state.title };
    return next;
}
