import type { ReportLayout, WorkDocumentView } from '@dory/shared/types/work-document';
import { createSerializer, parseAsBoolean, parseAsInteger, parseAsString, parseAsStringLiteral } from 'nuqs';

import type { ChatReference } from './types';

export type ReportTarget = Extract<ChatReference, { kind: 'report' }>;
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
    if (!visual && (visualId || mode === 'edit')) return null;
    return {
        kind: 'report',
        id: document.id,
        title: document.title,
        revision: document.revision,
        version: document.version,
        ...(layout ? { layout } : {}),
        ...(visual ? { visualId: visual.id, visualTitle: visual.title, visualMode: mode } : {}),
    };
}
