'use client';

import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';

// Only mounted editors register. No document, result data or user identity is kept between mounts.
type Flush = () => Promise<ReportWorkingDraft | null>;
type DraftEvent = CustomEvent<{ documentId: string; flush?: Flush }>;

export function registerReportDraft(documentId: string, flush: Flush, refresh: () => void) {
    const onFlush = (event: Event) => {
        const { detail } = event as DraftEvent;
        if (detail.documentId === documentId) detail.flush = flush;
    };
    const onChange = (event: Event) => {
        if ((event as DraftEvent).detail.documentId === documentId) refresh();
    };
    window.addEventListener('dory:report-flush', onFlush);
    window.addEventListener('dory:report-draft', onChange);
    return () => {
        window.removeEventListener('dory:report-flush', onFlush);
        window.removeEventListener('dory:report-draft', onChange);
    };
}

export async function flushReportDraft(documentId: string): Promise<ReportWorkingDraft | null> {
    const event: DraftEvent = new CustomEvent('dory:report-flush', { detail: { documentId } });
    window.dispatchEvent(event);
    return event.detail.flush?.() ?? null;
}

export function notifyReportDraftChanged(documentId: string) {
    window.dispatchEvent(new CustomEvent('dory:report-draft', { detail: { documentId } }));
}
