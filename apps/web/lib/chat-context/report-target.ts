import type { ReportLayout, WorkDocumentView } from '@dory/shared/types/work-document';
import { createSerializer, parseAsBoolean, parseAsInteger, parseAsString, parseAsStringLiteral } from 'nuqs';

import { promptDraftSchema, reportVisualSelectionSchema, type ChatReference } from './types';
import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';

export type ReportTarget = Extract<ChatReference, { kind: 'report' }>;
// Keep selected values out of URLs and browser history. The server resolves every snapshot again.
const contextKey = (documentId: string, visualId = '') => JSON.stringify(['report-prompt', documentId, visualId]);
function writeContext(key: string, value: unknown) {
    if (typeof window === 'undefined') return;
    try {
        if (!value) window.sessionStorage.removeItem(key);
        else window.sessionStorage.setItem(key, JSON.stringify({ value, expires: Date.now() + 15 * 60_000 }));
    } catch {
        // Storage can be disabled.
    }
}
function readContext(key: string): unknown {
    if (typeof window === 'undefined') return;
    try {
        const item = JSON.parse(window.sessionStorage.getItem(key) ?? 'null');
        if (item?.expires > Date.now()) return item.value;
    } catch {
        return;
    }
}
export function rememberVisualContext(documentId: string, visualId: string, context: NonNullable<ReportTarget['selection']>) {
    if (visualId) writeContext(contextKey(documentId, visualId), reportVisualSelectionSchema.safeParse(context).data);
}
export function rememberPromptDraft(draft: ReportWorkingDraft) {
    if (draft.id)
        writeContext(contextKey(draft.documentId), { id: draft.id, baseRevision: draft.baseRevision, revision: draft.revision, reportRevision: draft.expectedReportRevision });
}
export function clearPromptContext(documentId: string, visualId?: string) {
    writeContext(contextKey(documentId), null);
    if (visualId) writeContext(contextKey(documentId, visualId), null);
}
export const reportTargetParsers = {
    visualId: parseAsString,
    visualMode: parseAsStringLiteral(['ask', 'edit'] as const),
    targetRevision: parseAsInteger,
    targetLayout: parseAsStringLiteral(['document', 'dashboard', 'slides'] as const),
    newWork: parseAsBoolean,
};
export const clearReportTarget = { visualId: null, visualMode: null, targetRevision: null, targetLayout: null };
const serialize = createSerializer({
    document: parseAsString,
    revision: parseAsInteger,
    chat: parseAsString,
    project: parseAsString,
    ...reportTargetParsers,
});

export function reportTargetUrl(
    organization: string,
    document: Pick<WorkDocumentView, 'id' | 'revision'> & Partial<Pick<WorkDocumentView, 'scope' | 'chatId'>>,
    visualId: string,
    mode: 'ask' | 'edit',
    newWork = false,
    layout?: ReportLayout,
) {
    return serialize(`/${encodeURIComponent(organization)}/work`, {
        document: document.id,
        revision: document.revision,
        targetRevision: document.revision,
        targetLayout: layout ?? null,
        chat: newWork ? null : (document.chatId ?? null),
        project: document.scope?.projectId ?? null,
        newWork: newWork || null,
        visualId: visualId || null,
        visualMode: mode,
    });
}

export function reportTargetReference(document: WorkDocumentView, visualId: string | null, mode: 'ask' | 'edit', layout?: ReportLayout | null): ReportTarget | null {
    const visual = visualId ? document.content.visuals.find(item => item.id === visualId) : null;
    const raw = readContext(contextKey(document.id));
    const workingDraft = raw && typeof raw === 'object' && 'reportRevision' in raw && raw.reportRevision === document.revision ? promptDraftSchema.safeParse(raw).data : undefined;
    if (!visual && (!workingDraft || !visualId) && (visualId || mode === 'edit')) return null;
    const selection = visualId ? reportVisualSelectionSchema.safeParse(readContext(contextKey(document.id, visualId))).data : undefined;
    return {
        kind: 'report',
        id: document.id,
        title: document.title,
        revision: document.revision,
        version: document.version,
        ...(layout ? { layout } : {}),
        ...(workingDraft ? { workingDraft } : {}),
        ...(selection ? { selection } : {}),
        ...(visualId ? { visualId, visualTitle: visual?.title ?? visualId, visualMode: mode } : {}),
    };
}
