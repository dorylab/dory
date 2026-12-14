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
