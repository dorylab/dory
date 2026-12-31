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

// Only the exact span emitted by Copilot can be corrected. An adjacent statement
// executed via a selection must never be compared against this draft.
type AppliedDraft = { proof: string; prefix: string; suffix: string; schema: string | null; at: number };
export const appliedDraftsAtom = atom<Record<string, AppliedDraft | undefined>>({});
export const applySqlDraftAtom = atom(null, (get, set, input: { tabId: string; sql: string; editor: string; proof?: string; schema?: string | null }) => {
    const { tabId, sql, editor, proof } = input;
    const at = Date.now();
    const drafts = Object.fromEntries(Object.entries(get(appliedDraftsAtom)).filter(([key, item]) => key !== tabId && item && at - item.at < 30 * 60_000));
    const start = editor.indexOf(sql);
    if (proof && sql && start >= 0 && start === editor.lastIndexOf(sql) && editor.length <= 100000) {
        drafts[tabId] = { proof, prefix: editor.slice(0, start), suffix: editor.slice(start + sql.length), schema: input.schema ?? null, at };
    }
    set(appliedDraftsAtom, drafts);
});

export function proofForExecution(draft: AppliedDraft | undefined, editor: string, execution: string, schema?: string | null) {
    if (!draft || draft.schema !== (schema ?? null) || Date.now() - draft.at >= 30 * 60_000 || !editor.startsWith(draft.prefix) || !editor.endsWith(draft.suffix)) return;
    const changed = editor.slice(draft.prefix.length, editor.length - draft.suffix.length);
    const normalize = (sql: string) => sql.trim().replace(/;$/, '').trimEnd();
    const start = editor.indexOf(execution);
    if (execution && start >= 0 && start === editor.lastIndexOf(execution) && normalize(changed) === normalize(execution)) return draft.proof;
}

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
