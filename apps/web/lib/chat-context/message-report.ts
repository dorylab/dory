import type { WorkDocumentSummary } from '@dory/shared/types/work-document';
import type { UIMessage } from 'ai';

import { chatTarget, type ReportReference } from './link-target';
import type { ChatMetadata } from './types';

type Report = Pick<WorkDocumentSummary, 'id' | 'revision' | 'version' | 'status' | 'archivedAt'>;

// A generation can reserve an ID and a draft revision without creating a readable version.
export function hasReportVersion(report: Report) {
    return !report.archivedAt && (report.version === undefined ? report.status === 'ready' : report.version > 0);
}

export function messageReportReference(message: UIMessage, messages: UIMessage[], reports: Report[]): ReportReference | undefined {
    const meta = message.metadata as ChatMetadata | undefined;
    const result = meta?.completion?.report;
    const id = result?.documentId || meta?.reportDocumentId;
    if (!id) return;
    const known = reports.find(item => item.id === id);
    if (known && !hasReportVersion(known)) return;
    if (result?.saved || (!result && meta?.reportSave?.status !== 'failed')) {
        return { id, revision: result?.revision ?? meta?.reportRevision };
    }
    // Failed writes must never target the staged revision. An explicit reference may be
    // from another Work and therefore missing from this conversation's documents list.
    const before = messages.slice(
        0,
        Math.max(
            0,
            messages.findIndex(item => item.id === message.id),
        ),
    );
    const userId = meta?.resumeUserMessageId ?? meta?.userMessageId;
    const prompt = before.findLast(item => item.role === 'user' && (!userId || item.id === userId));
    const references = (prompt?.metadata as ChatMetadata | undefined)?.references;
    const original = Array.isArray(references) ? references.find(ref => ref?.kind === 'report' && ref.id === id) : undefined;
    if (original?.kind === 'report' && original.revision) return { id, revision: original.revision };
    if (known) return { id, revision: known.revision };
    const previous = before.findLast(item => {
        const saved = (item.metadata as ChatMetadata | undefined)?.completion?.report;
        return item.role === 'assistant' && saved?.documentId === id && saved.saved;
    });
    const saved = (previous?.metadata as ChatMetadata | undefined)?.completion?.report;
    if (saved?.revision) return { id, revision: saved.revision };
}

/** Keep a generated link's text, but do not offer a preview for an unpublished draft or its evidence groups. */
export function unpublishedReportLink(href: string, id: string, organization: string, organizationId: string) {
    if (href.startsWith('dory://evidence-group/')) return true;
    if (!href.startsWith('dory://') && !href.startsWith('/')) return false;
    const target = chatTarget(href, { organization, organizationId, location: 'https://dory.invalid/', desktop: false });
    return target.kind === 'report' && target.report.id === id;
}
