import type { MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import { atom } from 'jotai';
import type { QueryExecutePayload } from '@/lib/client/sql-console-query-stream';

export type MemoryRun = {
    organizationId: string;
    connectionId: string;
    userId: string;
    tabId: string;
    sessionId: string;
};

// An ephemeral result, never persisted alongside result sets or query history.
export const memoryNoticeAtom = atom<(MemoryRun & { suggestion: MemorySuggestion }) | null>(null);

export function eligibleMemoryRun(run: MemoryRun, payload: QueryExecutePayload, finished: boolean) {
    if (!finished || payload.queryResultSets.length !== 1) return false;
    const { session } = payload;
    const [result] = payload.queryResultSets;
    return (
        session.status === 'success' &&
        session.source === 'sql-console' &&
        session.userId === run.userId &&
        session.connectionId === run.connectionId &&
        session.tabId === run.tabId &&
        session.sessionId === run.sessionId &&
        result?.sessionId === run.sessionId &&
        result.setIndex === 0 &&
        result.status === 'success' &&
        (result.sqlOp === 'SELECT' || result.sqlOp === 'WITH')
    );
}

export function matchesMemoryRun(run: MemoryRun, current: Partial<MemoryRun> & { setIndex: number }) {
    return (
        current.setIndex === 0 &&
        run.organizationId === current.organizationId &&
        run.userId === current.userId &&
        run.connectionId === current.connectionId &&
        run.tabId === current.tabId &&
        run.sessionId === current.sessionId
    );
}
