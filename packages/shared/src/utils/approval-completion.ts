import type { ChatCompletion } from '../types/chat-completion';
import type { WorkWriteBatchStatus } from '../types/work-write';

type Receipt = { status: WorkWriteBatchStatus; partialWrite?: boolean };
const outcomes = {
    rejected: 'APPROVAL_REJECTED',
    expired: 'APPROVAL_EXPIRED',
    failed: 'TOOL_FAILED',
    unknown: 'WRITE_UNCONFIRMED',
    pending: 'APPROVAL_PENDING',
    running: 'APPROVAL_PENDING',
};

/** Receipts must cover the same conversation and request. They never grant a retry. */
export function reconcileApprovalCompletion(completion: ChatCompletion, receipts: readonly Receipt[]): ChatCompletion {
    if (completion.status !== 'partial' || !completion.unfinished.includes('APPROVAL_PENDING') || !receipts.length) return completion;

    const unfinished = new Set(completion.unfinished.filter(code => code !== 'APPROVAL_PENDING'));
    const otherFailures = unfinished.size > 0;
    for (const { status } of receipts) {
        if (status !== 'success') unfinished.add(outcomes[status] ?? 'WRITE_UNCONFIRMED');
    }

    let status: ChatCompletion['status'] = 'partial';
    if (!unfinished.size) status = 'completed';
    else if (!otherFailures && receipts.every(receipt => receipt.status === 'rejected')) status = 'aborted';
    else if (
        !otherFailures &&
        !unfinished.has('APPROVAL_PENDING') &&
        !completion.completed.length &&
        !completion.report?.saved &&
        !receipts.some(receipt => receipt.status === 'success' || receipt.partialWrite)
    )
        status = 'failed';
    return { ...completion, status, unfinished: [...unfinished], canContinue: false };
}

export function pendingApprovalRequestId(metadata: unknown): string | undefined {
    const turn = metadata as { requestId?: unknown; completion?: ChatCompletion } | null;
    const summary = turn?.completion;
    if (typeof turn?.requestId !== 'string' || summary?.status !== 'partial' || !Array.isArray(summary.completed) || !Array.isArray(summary.unfinished)) return;
    if (summary.unfinished.includes('APPROVAL_PENDING')) return turn.requestId;
}

export function applyApprovalReceipts<T>(metadata: T, receipts: readonly Receipt[]): T {
    if (!receipts.length || !pendingApprovalRequestId(metadata)) return metadata;
    const current = (metadata as { completion: ChatCompletion }).completion;
    const completion = reconcileApprovalCompletion(current, receipts);
    if (completion.status === current.status && completion.canContinue === current.canContinue && completion.unfinished.join() === current.unfinished.join()) return metadata;
    // TOOL_FAILED may also be an unrelated tool failure. Mark only reasons
    // introduced by projecting this turn's actual approvals.
    const approvalFailure = !current.unfinished.includes('TOOL_FAILED') && completion.unfinished.includes('TOOL_FAILED');
    return { ...metadata, completion, responseStatus: completion.status, ...(approvalFailure && { approvalFailure: true }) };
}
