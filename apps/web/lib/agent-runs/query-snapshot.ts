import { queryOptions } from '@tanstack/react-query';

import { appliedFromEvents } from './applied-knowledge';
import type { KnowledgeEvent } from './applied-knowledge';
import type { AppliedKnowledge } from '@dory/shared/types/knowledge-citation';
import type { ArtifactSummary } from '@/lib/artifacts/types';

export type SavedQuery = {
    session: {
        sessionId: string;
        sqlText: string;
        database: string | null;
        connectionId?: string | null;
        tabId?: string | null;
        status: string;
        startedAt?: string;
        durationMs?: number | null;
        errorMessage?: string | null;
    };
    queryResultSets: Array<{
        setIndex?: number;
        resultSetId?: string | null;
        sqlText?: string;
        status?: string;
        columns: Array<{ name: string; type?: string | null }> | null;
        rowCount: number | null;
        limited?: boolean | null;
    }>;
    results: unknown[][];
};

export function querySnapshotOptions(organization: string, workId: string) {
    return queryOptions({
        queryKey: ['agent-query-snapshot', organization, workId],
        staleTime: 60_000,
        queryFn: async ({ signal }): Promise<{ sessions: SavedQuery[]; artifacts: ArtifactSummary[]; appliedKnowledge: AppliedKnowledge[] }> => {
            const response = await fetch(`/api/works/${encodeURIComponent(workId)}/snapshot`, { signal });
            if (!response.ok) throw new Error('Unable to load SQL evidence');
            const body = (await response.json()) as { data: { snapshot: { sessions: SavedQuery[] }; artifacts?: ArtifactSummary[]; events?: KnowledgeEvent[] } };
            return { sessions: body.data.snapshot.sessions, artifacts: body.data.artifacts ?? [], appliedKnowledge: appliedFromEvents(body.data.events ?? [], workId) };
        },
    });
}
