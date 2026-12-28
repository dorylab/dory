import { isPluginConnection } from '@getdory/app-protocol';
import { ActionError, assertActionAllowed, getActionAvailability, type ActionContext, type ActionId } from '@dory/actions';
import type { DBService } from '@dory/database';
import { getRuntimeForServer } from '@dory/shared/runtime';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { createWebActionAuditSink } from '@/lib/actions/server/action-audit';
import { connectionManagement, getAgentActionPolicy, reviewedDatabaseChanges } from '@/lib/actions/server/agent-policy';
import { executeAction } from '@/lib/actions/server/execute';
import { webActionRegistry } from '@/lib/actions/server/registry';
import { allowedSources } from '@/lib/actions/server/source-access';
import type { WebActionServices } from '@/lib/actions/server/types';
import type { NextRequest } from 'next/server';
import { resolveBackgroundAccess } from './authz/background';
import { allowsKnowledgeModel, resolveKnowledgeAccess, runKnowledgeScope } from './knowledge-access';

type Context = ActionContext<WebActionServices>;
type Action = ReturnType<typeof webActionRegistry.list>[number];
// Only operations that pass an explicit, checked database to the driver may run in a database-limited Work.
const databaseReads = new Set([
    'schema.listTables',
    'schema.listSchemas',
    'schema.listViews',
    'schema.listMaterializedViews',
    'schema.listFunctions',
    'schema.getFunctionDetail',
    'schema.listSequences',
    'schema.listExtensions',
    'schema.describeTable',
    'schema.describeColumnFields',
    'schema.getGraph',
    'table.getProfile',
    'table.getIndexes',
    'table.getProperties',
    'table.getStats',
    'table.getDdl',
    'table.preview',
]);

export function workActionScope(work: { connectionId?: string | null; metadata?: Record<string, unknown> | null }): AnalysisScope | undefined {
    if (work.metadata?.analysisScope) return work.metadata.analysisScope as AnalysisScope;
    if (!work.connectionId) return undefined;
    const { database } = (work.metadata?.chatTurn ?? {}) as { database?: string };
    return { connectionMode: 'manual', connectionIds: [work.connectionId], ...(database ? { databasesByConnection: { [work.connectionId]: [database] } } : {}) };
}
const knowledgeSearch = new Set(['knowledge.searchKnowledge', 'knowledge.getKnowledgeSource', 'knowledge.getVerifiedQuery', 'knowledge.searchVerifiedQueries']);
const databaseActions = new Set(['query.change', 'query.studioChange', 'connection.createLocalSample', ...reviewedDatabaseChanges]);

export function agentActionAvailability(ctx: Context, action: Action, writable?: boolean) {
    const policy = getAgentActionPolicy(action);
    const base = getActionAvailability(ctx, action);
    const scope = ctx.services.analysisScope;
    const work = !!ctx.services.agentTurn;
    let reason = policy.reason;
    if (action.id.startsWith('work.project.') && ctx.actor.metadata?.principalType === 'service') reason = 'Work projects require a personal account.';
    if (databaseActions.has(action.id) && writable === false) reason = 'Work AI database access is read-only.';
    if (connectionManagement.has(action.id) && (allowedSources(ctx) || allowedSources(ctx, 'write')))
        reason = 'This grant is limited to existing sources. Connection management needs unrestricted source access.';
    if (action.id === 'query.studioRead' || action.id === 'query.studioChange') {
        if (!work || !scope?.connectionIds.some(isPluginConnection)) reason = 'Select a Studio source in Work.';
        else if (action.id === 'query.studioChange' && !ctx.services.approvedStudioSource && ctx.services.workGrant?.mode !== 'ask')
            reason = 'Select Ask before writing to review Studio changes.';
    }
    if (work) {
        if (policy.access === 'write' && !ctx.services.workGrant && !ctx.services.approvedDatabaseRevision) reason = 'This Work conversation is read-only.';
        if (policy.access === 'write' && (!ctx.access.permissions.work?.write || ctx.actor.metadata?.principalType === 'service'))
            reason = 'An active personal Work session is required.';
        if (action.id === 'query.change' && !ctx.services.workWrite) reason = 'Select an authorized writable target and enable writing in Work.';
        if (action.id === 'query.readOnlyExecute') reason = 'Use sqlRunner or dory_run_readonly_sql so this Work retains evidence.';
        if (reviewedDatabaseChanges.has(action.id) && !ctx.services.workWrite && !ctx.services.approvedDatabaseRevision)
            reason = 'Select an authorized writable target and enable writing in Work.';
        if (connectionManagement.has(action.id) && (scope?.projectId || scope?.connectionMode !== 'auto'))
            reason = 'Manage connections from global Work with Auto source selection.';
        if (['report.create', 'report.update'].includes(action.id)) reason = 'Use the dedicated Work report tools to preserve revisions and evidence.';
        if (action.domain === 'knowledge' && ctx.services.knowledgeAccess?.disabled) {
            reason = 'Use Knowledge search and detail tools within the selected bases.';
        }
        if (
            scope &&
            Object.keys(scope.databasesByConnection ?? {}).length &&
            !reviewedDatabaseChanges.has(action.id) &&
            !databaseReads.has(action.id) &&
            !['query.change', 'query.studioRead', 'query.studioChange', 'catalog.search', 'catalog.read', 'catalog.workspace'].includes(action.id) &&
            !action.id.startsWith('work.project.') &&
            !knowledgeSearch.has(action.id)
        ) {
            reason = 'Use the dedicated tools within the selected databases or switch to a whole connection.';
        }
    }
    return { ...base, runnable: base.runnable && policy.mode === 'execute' && !reason, mode: policy.mode, reason };
}

function forbidden(message: string): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', message, { status: 403 });
}

// Preserve real role/token grants. Work's SQL selection can narrow them, never replace them.
export function scopeAgentAction(ctx: Context, action: Action, input: Record<string, unknown>): Context {
    const scope = ctx.services.analysisScope;
    const turn = ctx.services.agentTurn;
    if (!turn) return ctx;
    const availability = agentActionAvailability(ctx, action);
    if (availability.reason) forbidden(availability.reason);
    if ((input.workId && input.workId !== turn.workId) || (input.agentRunId && input.agentRunId !== turn.workId)) forbidden('Work changed.');
    if (
        action.domain === 'knowledge' &&
        ctx.services.knowledgeAccess &&
        typeof input.knowledgeModelId === 'string' &&
        !allowsKnowledgeModel(ctx.services.knowledgeAccess, input.knowledgeModelId)
    )
        forbidden('Knowledge is outside the selected scope.');
    if (!scope) return ctx;
    if (input.identityId) forbidden('Use the current Work identity.');
    if (databaseReads.has(action.id) && Object.keys(scope.databasesByConnection ?? {}).length && (typeof input.database !== 'string' || !input.database))
        forbidden('Choose a selected database.');
    const prior = ctx.access.permissions.connection.read ? allowedSources(ctx) : [];
    const allowed = scope.connectionIds.filter(id => !prior || prior.includes(id));
    if (connectionManagement.has(action.id)) {
        if (['connection.update', 'connection.duplicate', 'connection.delete'].includes(action.id) && (typeof input.id !== 'string' || !allowed.includes(input.id)))
            forbidden('Select an existing connection.');
        return ctx;
    }
    const connectionId = typeof input.connectionId === 'string' ? input.connectionId : ctx.currentConnectionId;
    if (connectionId && (!allowed.includes(connectionId) || !isAnalysisDatabaseAllowed(scope, connectionId, typeof input.database === 'string' ? input.database : null)))
        forbidden('Target is outside the selected scope.');
    return { ...ctx, actor: { ...ctx.actor, metadata: { ...ctx.actor.metadata, allowedConnectionIds: allowed } } };
}

export async function proposeWorkAction(ctx: Context, action: Action, raw: unknown) {
    const turn = ctx.services.agentTurn;
    if (!ctx.services.workGrant) forbidden('This Work conversation is read-only.');
    if (!turn || !ctx.access.permissions.work?.write || ctx.actor.metadata?.principalType === 'service') forbidden('An active personal Work session is required.');
    const parsed = action.inputSchema.safeParse(raw);
    if (!parsed.success) throw new ActionError('ACTION_INPUT_INVALID', 'Check inputs using describe.', { status: 400, details: parsed.error.issues });
    // Check permissions before either manual review or automatic execution.
    await assertActionAllowed({ ...ctx, services: { ...ctx.services, agentPreflight: true } }, action, parsed.data, { confirmationToken: 'preflight' });
    const { queueWorkAction } = await import('./work-action-approval');
    return queueWorkAction(ctx, action.id, parsed.data);
}

export async function executeApprovedWorkAction(params: {
    db: DBService;
    req: NextRequest;
    writeRevision: string;
    automatic?: boolean;
    organizationId: string;
    userId: string;
    workId: string;
    requestId: string;
    chatId: string;
    actionId: ActionId;
    input: unknown;
}) {
    const { db, organizationId, userId, workId, requestId, actionId, input, chatId } = params;
    const action = webActionRegistry.get(actionId);
    if (!action || getAgentActionPolicy(action).access !== 'write' || actionId === 'query.change') forbidden('Action unavailable.');
    const owner = { organizationId, userId };
    const [access, work, chat, session] = await Promise.all([
        resolveBackgroundAccess(db, organizationId, userId),
        db.works.getById({ ...owner, workId }),
        db.chat.readSession({ ...owner, sessionId: chatId }),
        db.chat.writes.session({ ...owner, sessionId: chatId }),
    ]);
    const turn = work?.metadata?.chatTurn as { requestId?: string } | undefined;
    if (
        !session ||
        session.mode !== (params.automatic ? 'full' : 'ask') ||
        session.revision !== params.writeRevision ||
        session.requestId !== requestId ||
        !access?.isMember ||
        !access.permissions.work?.write ||
        !work ||
        work.archivedAt ||
        work.metadata?.source !== 'internal_chat' ||
        work.metadata.chatId !== chatId ||
        turn?.requestId !== requestId ||
        !chat ||
        chat.userId !== userId ||
        chat.archivedAt ||
        chat.tabId
    )
        forbidden('Access or Work changed.');
    const scope = workActionScope(work);
    if ((scope?.projectId ?? null) !== (chat.projectId ?? null)) forbidden('Project changed.');
    if (scope?.projectId && (await db.workProjects.get({ ...owner, projectId: scope.projectId })).revision !== scope.projectRevision) forbidden('Project changed.');
    const parsed = action.inputSchema.parse(input);
    let approvedStudioSource: WebActionServices['approvedStudioSource'];
    if (params.automatic || reviewedDatabaseChanges.has(action.id) || actionId === 'query.studioChange') {
        const { writeAccess } = await import('./work-write-access');
        const current = await writeAccess({ ...owner, db, req: params.req, sessionId: chatId }, { expectedRevision: params.writeRevision }).catch(() =>
            forbidden('Database grant changed.'),
        );
        const target = parsed.target ?? parsed;
        if (actionId === 'query.studioChange') {
            approvedStudioSource = current.studios.find(s => s.id === target.connectionId && s.type === target.driver);
            if (params.automatic || current.state.mode !== 'ask' || !approvedStudioSource) forbidden('Studio approval changed.');
        }
        if (
            current.requestId !== requestId ||
            current.state.mode === 'read' ||
            current.state.revision !== params.writeRevision ||
            (params.automatic && current.state.mode !== 'full') ||
            (reviewedDatabaseChanges.has(action.id) && !current.targets.some(t => t.connectionId === target.connectionId && t.database === target.database))
        )
            forbidden('Database grant changed.');
    }
    params.req.signal.throwIfAborted();
    const ctx: Context = {
        ...owner,
        requestId,
        access,
        signal: params.req.signal,
        runtime: getRuntimeForServer(),
        actor: { type: 'agent', id: userId, scopes: ['read', 'write'] },
        currentConnectionId: work.connectionId,
        audit: createWebActionAuditSink(db),
        services: {
            db,
            approvedDatabaseRevision: params.writeRevision,
            approvedStudioSource,
            analysisScope: scope,
            knowledgeAccess: resolveKnowledgeAccess(runKnowledgeScope(scope, work.connectionId), access.sourceScope?.read ?? null),
            agentTurn: { workId, requestId, responseMessageId: 'msg_' + requestId },
        },
    };
    const scoped = scopeAgentAction(ctx, action, parsed);
    const { data } = await executeAction(scoped, actionId, input, { confirmationToken: params.automatic ? 'work-write-policy' : 'work-user-approved' });
    if (data && typeof data === 'object' && (('success' in data && data.success === false) || ('ok' in data && data.ok === false)))
        throw new Error('Check the result before retrying.');
    return data;
}
