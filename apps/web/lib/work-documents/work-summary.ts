import type { AgentWorkOutput, AgentWorkStatus, AgentWorkSummary } from '@dory/shared/types/agent-work';

export function workStatus(status: string | null | undefined, metadata: Record<string, unknown> | null): AgentWorkStatus {
    const turn = metadata?.chatTurn as { outcome?: string; completion?: { status: string } } | undefined;
    if (status === 'active') return 'running';
    const completion = turn?.completion?.status;
    if (turn?.outcome === 'aborted' || completion === 'aborted') return 'stopped';
    if (completion === 'partial') return 'partial';
    // Older runs may have contradictory SDK, response and persistence results.
    if (status === 'error' || turn?.outcome === 'failed' || completion === 'failed') return 'failed';
    return status === 'completed' || completion === 'completed' ? 'completed' : 'idle';
}

export function workActivity(status: string | null | undefined, metadata: Record<string, unknown> | null): Pick<AgentWorkSummary, 'status' | 'needsInput' | 'unreadRequestId'> {
    const state = workStatus(status, metadata);
    const turn = metadata?.chatTurn as
        | {
              requestId?: string;
              unread?: boolean;
              approvalState?: 'pending' | 'running';
              definitionReviewStatus?: string;
              completion?: { inputRequired?: 'clarification' };
          }
        | undefined;
    if (!turn || state === 'running' || state === 'stopped' || state === 'failed') return { status: state };
    if (turn.approvalState === 'pending') return { status: state, needsInput: 'approval' };
    if (turn.approvalState === 'running') return { status: 'running' };
    if (turn.definitionReviewStatus === 'awaiting_choice') return { status: state, needsInput: 'definition' };
    if (turn.completion?.inputRequired === 'clarification') return { status: state, needsInput: 'clarification' };
    // Older turns have no unread flag. A title edit or new artifact must never create a notification.
    if (state === 'completed' && turn.unread && turn.requestId) return { status: state, unreadRequestId: turn.requestId };
    return { status: state };
}

export function workCounts(outputs: AgentWorkOutput[]): AgentWorkSummary['counts'] {
    return outputs.reduce((counts, output) => ({ ...counts, [output.type]: counts[output.type] + 1 }), { report: 0, chart: 0, result: 0 });
}

export function searchWorks(works: AgentWorkSummary[], query: string) {
    const normalized = query.trim().toLocaleLowerCase();
    return works.flatMap(work => {
        const titleMatch = (work.title ?? '').toLocaleLowerCase().includes(normalized);
        const output = normalized ? work.outputs.find(item => item.title.toLocaleLowerCase().includes(normalized)) : undefined;
        return !normalized || titleMatch || output ? [{ work, matchedOutput: !titleMatch ? output?.title : undefined }] : [];
    });
}
