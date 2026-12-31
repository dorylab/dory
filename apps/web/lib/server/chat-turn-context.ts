import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ChatMessageRecord, ChatSessionRecord } from '@dory/shared/types/chat';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { ConnectionType } from '@dory/shared/types/connections';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import type { DBService } from '@dory/database';
import type { UIMessage } from 'ai';
import { z } from 'zod';
import type { CopilotEnvelopeV1 } from '@/app/(app)/[organization]/[connectionId]/chatbot/copilot/types/copilot-envelope';
import { getChatResumeRequest } from '@/lib/ai/chat-response-state';
import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { isPluginConnection } from '@getdory/app-protocol';

type Scope = {
    connectionId?: string | null;
    connectionType?: ConnectionType | null;
    database?: string | null;
    activeSchema?: string | null;
    table?: string | null;
    tableSchema?: string | null;
    tabId?: string | null;
    analysisScope?: AnalysisScope;
    projectId?: string | null;
    projectRevision?: number;
};
type Snapshot = Scope & { editorKey?: string; version: 1 };
type Owner = { userId: string; organizationId: string };
export const databaseChoice = z.object({ connectionId: z.string().trim().min(1), database: z.string().trim().min(1) });

// Never retain the editor text or a result preview in the turn's routing metadata.
function editorKey(envelope?: CopilotEnvelopeV1 | null) {
    if (!envelope) return undefined;
    const identity =
        envelope.surface === 'sql'
            ? [envelope.surface, envelope.context.draft.editorText, envelope.context.draft.selection, envelope.context.resultSet?.sessionId, envelope.context.resultSet?.setIndex]
            : [envelope.surface, envelope.context.table.name, envelope.context.table.schema, envelope.context.table.selectedColumn];
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

export function turnSnapshot(scope: Scope, envelope?: CopilotEnvelopeV1 | null): Snapshot {
    return { ...scope, version: 1, editorKey: editorKey(envelope) };
}

// A retry is a new user turn. Bind it to the original server-side request and
// its actual database selection, including the resolved sources of auto mode.
export function matchesWriteRetry(history: ChatMessageRecord[], requestId: string, messageId: string, scope: Scope) {
    if (history.some(item => item.id === messageId)) return false;
    const prior = history.find(item => item.role === 'assistant' && item.metadata?.requestId === requestId);
    const user = history.find(item => item.role === 'user' && item.id === prior?.metadata?.userMessageId);
    const saved = user?.metadata?.turnScope as Snapshot | undefined;
    if (!saved || saved.version !== 1 || saved.tabId || saved.editorKey || prior?.metadata?.reportDocumentId || user?.metadata?.outputIntent === 'report') return false;
    const sources = (selection?: AnalysisScope) =>
        selection?.connectionIds
            .slice()
            .sort()
            .map(id => [id, getAnalysisDatabases(selection, id)?.slice().sort()]);
    return (
        (saved.projectId ?? null) === (scope.projectId ?? null) &&
        (saved.projectRevision ?? null) === (scope.projectRevision ?? null) &&
        (saved.connectionId ?? null) === (scope.connectionId ?? null) &&
        (saved.database ?? null) === (scope.database ?? null) &&
        (saved.activeSchema ?? null) === (scope.activeSchema ?? null) &&
        JSON.stringify(sources(saved.analysisScope)) === JSON.stringify(sources(scope.analysisScope))
    );
}

export function currentTurn(messages: UIMessage[], requestMessageId?: string): UIMessage {
    const current = messages.at(-1);
    if (!current || current.role !== 'user' || !current.id || !Array.isArray(current.parts) || (requestMessageId && requestMessageId !== current.id))
        throw new DatabaseError('A current user message is required.', 400);
    if (current.parts.some(part => part.type !== 'text' && part.type !== 'file')) throw new DatabaseError('Invalid user message.', 400);
    return { id: current.id, role: 'user', parts: current.parts };
}

export function authorizedHistory(history: ChatMessageRecord[], current: UIMessage, restart: boolean) {
    const duplicate = history.findIndex(item => item.id === current.id);
    const before = duplicate < 0 ? history : history.slice(0, duplicate);
    const start = before.findLastIndex(item => item.role === 'user' && item.metadata?.analysisRestart === true);
    const messages: UIMessage[] = [];
    if (!restart)
        for (const item of before.slice(Math.max(0, start))) {
            if (item.role !== 'user' && item.role !== 'assistant') continue;
            messages.push({ id: item.id, role: item.role, parts: item.parts as UIMessage['parts'], metadata: item.metadata ?? undefined });
        }
    return [...messages, current];
}

export async function resolveResume(
    db: DBService,
    owner: Owner,
    session: ChatSessionRecord,
    history: ChatMessageRecord[],
    body: Scope & { resumeMessageId: string; copilotEnvelope?: CopilotEnvelopeV1 | null; restartDatabase?: unknown },
) {
    const prior = history.find(item => item.id === body.resumeMessageId && item.role === 'assistant');
    const original = getChatResumeRequest(history, body.resumeMessageId);
    if (!prior || !original || session.archivedAt || history.at(-1)?.id !== prior.id) throw new DatabaseError('This response cannot be resumed.', 400);
    const completion = prior.metadata?.completion as import('@dory/shared/types/chat-completion').ChatCompletion;
    const text = getChatResponseText(original.parts);
    const envelope = body.copilotEnvelope;
    const boundConnection = original.connectionId ?? session.connectionId;
    if (
        (session.tabId ?? null) !== (body.tabId ?? null) ||
        (session.type === 'copilot' && (!envelope || envelope.meta?.tabId !== session.tabId)) ||
        (envelope && (!session.tabId || envelope.meta?.connectionId !== boundConnection)) ||
        (body.connectionId && boundConnection && body.connectionId !== boundConnection)
    ) {
        throw new DatabaseError('Reopen the original connection and editor to continue.', 409);
    }
    // Follow the latest response for routing, but keep the original question on every continuation.
    const latest = history.findLast(item => item.role === 'user');
    const recent = latest?.id === prior.metadata?.userMessageId ? latest?.metadata?.turnScope : undefined;
    let saved = (recent ?? original.metadata?.turnScope) as Snapshot | undefined;
    if (saved?.connectionId && boundConnection && saved.connectionId !== boundConnection) throw new DatabaseError('Original data source changed.', 409);
    // A mutable Run is evidence only while it still describes exactly this response.
    if (!saved && prior.metadata?.requestId && typeof prior.metadata.agentRunId === 'string' && !prior.metadata.resumeUserMessageId) {
        const run = await db.works.getById({ ...owner, workId: prior.metadata.agentRunId });
        const data = run?.metadata;
        const turn = data?.chatTurn as { requestId?: string; database?: string } | undefined;
        if (
            data?.source === 'internal_chat' &&
            data.chatId === session.id &&
            turn?.requestId === prior.metadata.requestId &&
            (run?.connectionId ?? null) === (original.connectionId ?? null)
        ) {
            const scope = data.analysisScope as AnalysisScope | undefined;
            saved = turnSnapshot({
                connectionId: original.connectionId,
                database: typeof turn.database === 'string' ? turn.database : null,
                analysisScope: scope,
                tabId: session.tabId,
                projectId: scope?.projectId,
                projectRevision: scope?.projectRevision,
            });
        }
    }
    const projectScope = original.metadata?.projectScope as AnalysisScope | undefined;
    if ((saved?.projectId ?? projectScope?.projectId ?? null) !== (session.projectId ?? null) || (saved && saved.tabId !== session.tabId && (saved.tabId || session.tabId)))
        throw new DatabaseError('Review the original project and tab before continuing.', 409);
    if (saved?.editorKey && saved.editorKey !== editorKey(envelope)) throw new DatabaseError('The editor changed. Review the query before starting a new analysis.', 409);
    const originalScope = saved?.analysisScope ?? projectScope;
    // Freeze the actual set used by this turn. Re-expanding "auto" on resume would
    // quietly switch connections after a permission or workspace change.
    const scope: AnalysisScope | undefined = originalScope && {
        ...originalScope,
        connectionMode: originalScope.connectionIds.length ? 'manual' : 'none',
    };
    const connectionId = saved?.connectionId ?? boundConnection;
    const sources = scope?.connectionIds ?? (connectionId ? [connectionId] : []);
    const sqlSources = sources.filter(id => !isPluginConnection(id));
    const sql =
        completion.completed.some(name => /sqlRunner|readonly_sql|exploreSchema|getSchemaGraph|explore_schema|schema_graph/.test(name)) ||
        prior.parts.some(part => /sqlRunner|readonly_sql|exploreSchema|getSchemaGraph|explore_schema|schema_graph/.test(String('toolName' in part ? part.toolName : part.type))) ||
        completion.unfinished.some(code => /DATABASE|SQL|SCHEMA/.test(code)) ||
        /\b(?:select|query|sql|database|table|orders|rows|count|revenue|sales|aggregate|transactions|ventas|consultar)\b|查[看询]|统计|数据库|订单|表中|多少|数据表|销售|汇总|交易|销量|营收|金额|趋势|売上|集計/i.test(
            text,
        );
    const missingWorkScope = !scope && !connectionId && Boolean(body.analysisScope);
    const needsDatabase =
        scope?.connectionMode !== 'none' &&
        (sqlSources.length > 0 || missingWorkScope) &&
        (sql || session.type === 'copilot') &&
        !(scope ? sqlSources.every(id => getAnalysisDatabases(scope, id)?.length) : saved?.database);
    const restart = Boolean(body.restartDatabase);
    if (restart && !needsDatabase) throw new DatabaseError('Unexpected database selection.', 400);
    const choice = restart ? databaseChoice.parse(body.restartDatabase) : undefined;
    const allowed = choice && getAnalysisDatabases(scope, choice.connectionId);
    if (choice && ((sqlSources.length && !sqlSources.includes(choice.connectionId)) || (allowed && !allowed.includes(choice.database))))
        throw new DatabaseError('Invalid data source.', 403);
    const work = Boolean(scope || (!connectionId && body.analysisScope));
    // Client scope can populate a picker, but it is never proof of the old selection.
    const selection: AnalysisScope | undefined =
        scope ??
        (work
            ? {
                  connectionIds: [],
                  connectionMode: needsDatabase ? 'auto' : 'none',
                  knowledgeMode: 'none',
              }
            : undefined);
    const restored: Scope = {
        ...saved,
        connectionId: work ? null : connectionId,
        tabId: session.tabId,
        projectId: session.projectId,
        projectRevision: saved?.projectRevision ?? projectScope?.projectRevision,
        analysisScope: selection,
    };
    if (choice) {
        restored.database = work ? null : choice.database;
        restored.activeSchema = restored.table = restored.tableSchema = null;
        if (work)
            restored.analysisScope = {
                ...selection,
                connectionIds: [choice.connectionId],
                connectionMode: 'manual',
                databasesByConnection: { [choice.connectionId]: choice.database },
            };
        else restored.connectionId = choice.connectionId;
    }
    const database = restored.database;
    const copilotEnvelope =
        !envelope || restart || !saved?.editorKey
            ? null
            : envelope.surface === 'sql'
              ? { ...envelope, context: { ...envelope.context, baseline: { ...envelope.context.baseline, database } } }
              : { ...envelope, context: { ...envelope.context, database: database ?? undefined } };
    // An ambiguous text-only turn may continue without a database. Never allow a
    // later model decision to silently query the current sidebar/default database.
    const unbound = !database && (!scope || sqlSources.some(id => !getAnalysisDatabases(scope, id)?.length));
    const executionScope: AnalysisScope | undefined =
        unbound && !choice && !needsDatabase && (!scope || sqlSources.length)
            ? { ...scope, connectionIds: scope?.connectionIds.filter(isPluginConnection) ?? [], connectionMode: scope?.connectionIds.some(isPluginConnection) ? 'manual' : 'none' }
            : !work && connectionId && database
              ? { connectionIds: [connectionId], connectionMode: 'manual', databasesByConnection: { [connectionId]: database } }
              : undefined;
    return {
        original,
        text,
        selection: restored,
        restart,
        executionScope,
        needsDatabase: Boolean(needsDatabase && !choice),
        copilotEnvelope,
        report: restart ? undefined : completion.report,
    };
}
