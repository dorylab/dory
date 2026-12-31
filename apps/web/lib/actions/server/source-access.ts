import { ActionError, isAgentActor, type ActionContext } from '@dory/actions';
import { isPluginConnection } from '@getdory/app-protocol';

import { memoryFeatures } from '@/lib/server/knowledge-memory/features';
import { isProductionEnvironment, productionWriteError } from '@/lib/server/production-guard';

import { attachmentReadAccess } from './attachment-access';
import type { WebActionServices } from './types';

function forbidden(): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Data source access denied.', { status: 403 });
}

export function allowedSources(ctx: ActionContext<WebActionServices>, level: 'read' | 'write' = 'read'): string[] | null {
    const role = ctx.runtime === 'desktop' ? null : ctx.access.sourceScope?.[level];
    const token = ctx.actor.metadata?.allowedConnectionIds;
    if (!Array.isArray(token)) return role ?? null;
    return token.filter((id): id is string => typeof id === 'string' && (!role || role.includes(id)));
}

// A shared query already belongs to a knowledge base. Its model-scoped
// readers/editors use the same policy as other verified queries. Operations
// addressed to an installed data source must prove access to its live session.
const sourceBinding = new Set(['knowledge.create', 'knowledge.addDataSource', 'knowledge.replaceDataSources']);
const snapshotRegistration = new Set(['knowledge.saveQuery', 'knowledge.editSavedQuery', 'knowledge.createVerifiedQuery']);
const snapshotLibrary = new Set(['knowledge.listConnectionQueries', 'knowledge.collectQuery', 'knowledge.listQueryMembershipOptions', 'knowledge.queryOptions']);

// Write actions that target a single connection and must never mutate a production source.
// query.execute is guarded at statement level in execute-operation so read-only SQL still works.
const productionGuardedWriteActions = new Set(['table.commitUpdates', 'schema.renameTable', 'schema.tableDesign.apply', 'migration.execute']);

async function assertProductionWriteGuard(ctx: ActionContext<WebActionServices>, action: string, raw: unknown) {
    if (!productionGuardedWriteActions.has(action)) return;
    const input = (raw ?? {}) as { connectionId?: string; target?: { connectionId?: string } };
    const connectionId =
        action === 'migration.execute'
            ? input.target?.connectionId
            : typeof input.connectionId === 'string' && input.connectionId.trim()
              ? input.connectionId.trim()
              : ctx.currentConnectionId?.trim();
    if (!connectionId) return;
    const record = await ctx.services.db.connections.getById(ctx.organizationId, connectionId);
    if (isProductionEnvironment(record?.connection.environment)) throw productionWriteError();
}

const memoryActions = new Set([
    'knowledge.readObject',
    'knowledge.listObjects',
    'knowledge.objectModels',
    'knowledge.addObjects',
    'knowledge.removeObject',
    'knowledge.deleteObjectDocument',
    'knowledge.relinkObjectDocument',
    'knowledge.describeObject',
    'knowledge.saveObjectDocument',
    'knowledge.saveObjectMemory',
    'knowledge.deleteObjectMemory',
    'knowledge.readMemory',
    'knowledge.memoryVersions',
    'knowledge.saveMemory',
    'knowledge.restoreMemory',
    'knowledge.publishMemory',
    'knowledge.suggestMemory',
    'knowledge.dismissMemory',
    'knowledge.previewMemoryLearning',
    'knowledge.generateMemoryLearning',
]);

export async function authorizeSourceAction(ctx: ActionContext<WebActionServices>, action: string, raw: unknown) {
    if (memoryActions.has(action)) {
        if (!memoryFeatures.learning && (action === 'knowledge.previewMemoryLearning' || action === 'knowledge.generateMemoryLearning')) forbidden();
        const input = raw as {
            personal?: boolean;
            visibility?: string;
            connectionId?: string;
            target?: { connectionId: string };
            knowledgeModelId?: string | null;
            previousKnowledgeModelId?: string | null;
        };
        const singleObject = action === 'knowledge.objectModels' || (action.includes('Object') && action !== 'knowledge.listObjects' && action !== 'knowledge.addObjects');
        const connectionId = singleObject ? input.target?.connectionId : input.connectionId;
        const writingShared =
            action === 'knowledge.addObjects' ||
            action === 'knowledge.relinkObjectDocument' ||
            action === 'knowledge.deleteObjectDocument' ||
            (action === 'knowledge.removeObject' && !input.personal) ||
            input.visibility === 'team';
        if (writingShared && (!ctx.access.permissions.knowledge?.read || !ctx.access.permissions.knowledge.write)) forbidden();
        const { knowledgeModelId, previousKnowledgeModelId } = input;
        const allowed = allowedSources(ctx);
        if (
            !ctx.services.req ||
            ctx.runtime === 'headless' ||
            ctx.actor.type !== 'user' ||
            ctx.actor.id !== ctx.userId ||
            !ctx.access.isMember ||
            !connectionId ||
            (allowed && !allowed.includes(connectionId))
        )
            forbidden();
        for (const modelId of new Set([knowledgeModelId, previousKnowledgeModelId])) {
            if (!modelId) continue;
            const { knowledge } = ctx.access.permissions;
            if (!knowledge.read || (['knowledge.publishMemory', 'knowledge.restoreMemory', 'knowledge.saveObjectDocument'].includes(action) && !knowledge.write)) forbidden();
            if (!(await knowledgeVersionSources(ctx, modelId)).has(connectionId)) forbidden();
        }
        if (isPluginConnection(connectionId)) {
            const { resolveSnapshotSource } = await import('@/lib/server/apps/snapshot-source');
            const source = await resolveSnapshotSource(ctx, connectionId);
            if (source.id !== connectionId) forbidden();
            if (action === 'knowledge.saveMemory' || action === 'knowledge.saveObjectMemory') await ctx.services.db.knowledge.registerSnapshotSource(ctx.organizationId, source);
        } else if (!(await ctx.services.db.connections.getById(ctx.organizationId, connectionId))) forbidden();
        return;
    }
    await assertProductionWriteGuard(ctx, action, raw);
    await authorizeScopedAction(ctx, action, raw);
    const personal = action.startsWith('savedQuery.');
    const register = snapshotRegistration.has(action);
    if (!personal && !register && !sourceBinding.has(action) && !snapshotLibrary.has(action)) return;
    const input = (raw ?? {}) as { connectionId?: string; sourceConnectionId?: string; connectionIds?: string[] };
    const id = personal ? input.connectionId?.trim() || ctx.currentConnectionId?.trim() : (input.sourceConnectionId ?? input.connectionId);
    const ids = new Set((input.connectionIds ?? []).filter(isPluginConnection));
    if (id && isPluginConnection(id)) ids.add(id);
    if (!ids.size) return;
    if (sourceBinding.has(action)) {
        const { knowledgePlugins } = await import('@/lib/server/apps/work-agent');
        const live = await knowledgePlugins(ctx.services.db, { ...ctx.access, userId: ctx.userId, organizationId: ctx.organizationId }, ctx.signal);
        for (const id of ids) {
            const source = live.find(row => row.id === id);
            if (!source) forbidden();
            if (!ctx.services.agentPreflight) await ctx.services.db.knowledge.registerSnapshotSource(ctx.organizationId, source);
        }
        return;
    }
    const { resolveSnapshotSource } = await import('@/lib/server/apps/snapshot-source');
    for (const id of ids) {
        const source = await resolveSnapshotSource(ctx, id);
        if (source.id !== id) forbidden();
        if (register && !ctx.services.agentPreflight) await ctx.services.db.knowledge.registerSnapshotSource(ctx.organizationId, source);
    }
}

const scopedReportReads = new Set([
    'report.evidence.inspect',
    'report.evidence.rows',
    'report.workspace.context',
    'report.workspace.source',
    'report.component.sources',
    'report.evidence.candidates',
]);

async function authorizeReportRead(ctx: ActionContext<WebActionServices>, allowed: string[], raw: unknown) {
    const { documentId, revision, connectionId } = (raw ?? {}) as { documentId?: string; revision?: number; connectionId?: string };
    if (!documentId) forbidden();
    const owner = { organizationId: ctx.organizationId, userId: ctx.userId, documentId };
    const documents = ctx.services.db.workDocuments;
    const document = revision ? await documents.getVersion({ ...owner, revision }) : await documents.get(owner);
    const scope = ctx.services.analysisScope;
    if (scope?.projectId && scope.projectId !== document.scope.projectId) forbidden();
    const ids = document.scope.connectionIds;
    if (!ids.length || ids.some(id => !allowed.includes(id)) || (connectionId && !ids.includes(connectionId))) forbidden();
    // Old versions retain their original evidence even when a report is moved or its scope changes.
    if (document.content.evidence.some(item => item.attachmentSource || !item.connectionId || !ids.includes(item.connectionId))) forbidden();
}

const interactiveSourceActions = new Set([
    ...sourceBinding,
    'knowledge.metadata',
    'knowledge.inspectSchema',
    'knowledge.scheduleSchema',
    'knowledge.previewSchema',
    'knowledge.applySchema',
    'knowledge.saveResultDefinition',
    'knowledge.generateDocumentDraft',
    'knowledge.createDocumentBatch',
    'knowledge.createDocumentGenerationTask',
    'knowledge.retryDocumentGenerationTask',
]);
const scopedKnowledgeModelActions = new Set([
    ...interactiveSourceActions,
    'knowledge.removeDataSource',
    'knowledge.changeDirectory',
    'knowledge.createKnowledgeSource',
    'knowledge.createVerifiedQuery',
    'knowledge.listQuerySources',
    'knowledge.replaceQuerySources',
    'knowledge.deleteVerifiedQuery',
]);

async function authorizeWorkKnowledge(ctx: ActionContext<WebActionServices>, allowed: string[], action: string, raw: unknown) {
    const input = (raw ?? {}) as {
        knowledgeModelId?: string;
        knowledgeModelIds?: string[];
        connectionId?: string;
        connectionIds?: string[];
        sourceConnectionId?: string;
        connectorId?: string;
        edit?: unknown;
    };
    if (input.connectionId && !allowed.includes(input.connectionId)) forbidden();
    if (input.connectionIds?.some(id => !allowed.includes(id))) forbidden();
    if (action === 'knowledge.create') {
        if (!input.connectionIds?.length) forbidden();
        return;
    }
    if (action === 'knowledge.saveQuery') {
        // Editing a shared query can affect additional knowledge bases beyond those in the request.
        if (input.edit || !input.sourceConnectionId || !allowed.includes(input.sourceConnectionId)) forbidden();
        const models = new Set(input.knowledgeModelIds);
        if (input.knowledgeModelId) models.add(input.knowledgeModelId);
        for (const modelId of models) {
            if (!(await knowledgeVersionSources(ctx, modelId)).has(input.sourceConnectionId)) forbidden();
        }
        return;
    }
    if (['knowledge.listConnectionQueries', 'knowledge.collectQuery', 'knowledge.queryOptions'].includes(action)) {
        if (!input.connectionId) forbidden();
        return;
    }
    if ((action === 'knowledge.syncConnector' || action === 'knowledge.deleteConnector') && input.connectorId) {
        const connector = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, connectorId: input.connectorId });
        await knowledgeVersionSources(ctx, connector.knowledgeModelId);
        return;
    }
    if (!input.knowledgeModelId || !scopedKnowledgeModelActions.has(action)) forbidden();
    const links = await knowledgeVersionSources(ctx, input.knowledgeModelId);
    if (input.connectionId && action !== 'knowledge.addDataSource' && !links.has(input.connectionId)) forbidden();
    if (input.sourceConnectionId && !links.has(input.sourceConnectionId)) forbidden();
}

async function authorizeScopedAction(ctx: ActionContext<WebActionServices>, action: string, raw: unknown) {
    const allowed = allowedSources(ctx);
    if (!allowed) return;
    const { analysisScope: scope, agentTurn } = ctx.services;
    const agent = isAgentActor(ctx.actor.type);
    // An unrestricted global Work still carries a snapshot of the selected connections.
    // Never treat that snapshot as authorization for a different project, a bounded role, or a narrower token.
    const auto = agent && agentTurn && !ctx.access.sourceScope && scope?.connectionMode === 'auto' && !scope.projectId && scope.connectionIds.every(id => allowed.includes(id));
    if (action === 'report.refresh' || action === 'report.explore') return authorizeReportRead(ctx, allowed, raw);
    if (agent && (action === 'report.get' || (auto && scopedReportReads.has(action)))) return authorizeReportRead(ctx, allowed, raw);
    if (
        [
            // Handoff handlers resolve the original execution and verify each persisted data source.
            'work.runHandoffSql',
            'work.prepareSqlHandoff',
            'work.getSqlHandoff',
            'work.listSqlHandoffHistory',
            // Project handlers validate all saved and proposed connections and knowledge bases.
            'work.project.list',
            'work.project.get',
            'work.project.create',
            'work.project.update',
            'work.project.delete',
            'connection.list',
            'catalog.search',
            'catalog.read',
            'catalog.workspace',
            'report.get',
            'report.create',
            'report.update',
            'knowledge.list',
            'knowledge.navigation',
            'knowledge.searchObjects',
            // Private candidate handlers resolve the owner and source from persisted data.
            'knowledge.listCandidates',
            'knowledge.getCandidateDecision',
            'knowledge.updateCandidate',
            'knowledge.candidateTargets',
            'knowledge.previewCandidateMerge',
            'knowledge.confirmCandidateMerge',
            'knowledge.listPlugins',
            'knowledge.resultTargets',
            // Proposal handlers check the persisted handoff, project and current source grants.
            'knowledge.listVersions',
            'knowledge.getVersion',
            'knowledge.restoreVersion',
            'knowledge.getProposal',
            'knowledge.previewProposal',
            'knowledge.confirmProposal',
            'knowledge.retryProposal',
            'knowledge.dismissProposal',
            'knowledge.listDocumentGenerationTasks',
            'knowledge.getDocumentGenerationTask',
            'comparison.list',
            'artifact.list',
            'chart.buildChartProfile',
            'chart.buildResultContext',
        ].includes(action)
    )
        return; // The list handler filters its result.
    const input = (raw ?? {}) as {
        id?: string;
        connectionId?: string;
        resultSetId?: string;
        sessionId?: string;
        resultRef?: { sessionId: string };
        sourceArtifactId?: string;
        artifactId?: string;
        knowledgeModelId?: string;
        comparisonId?: string;
        input?: { meta?: { connectionId?: string } };
        source?: { connectionId: string };
        target?: { connectionId: string };
        plan?: { source: { connectionId: string } };
    };
    if (auto && action === 'chat.chart.update') {
        const work = await ctx.services.db.works.getById({ organizationId: ctx.organizationId, userId: ctx.userId, workId: agentTurn.workId });
        if (!input.sessionId || work?.metadata?.source !== 'internal_chat' || work.metadata.chatId !== input.sessionId) forbidden();
        return;
    }
    if (auto && action === 'query.auditSearch') {
        if (!input.connectionId || !allowed.includes(input.connectionId)) forbidden();
        return;
    }
    if (agent && ['ai.tabTitle', 'ai.tableStatsInsights'].includes(action)) return; // Only the supplied SQL or stats are used.
    if (agent && ['ai.fix-sql-error', 'ai.optimize-performance', 'ai.rewrite-sql', 'ai.to-aggregation'].includes(action)) {
        // Quick actions load schema context from a nested data source.
        const source = input.input?.meta?.connectionId;
        if (source && !allowed.includes(source)) forbidden();
        return;
    }
    if (
        (action === 'knowledge.getKnowledgeSource' || action === 'knowledge.updateKnowledgeSource' || (auto && action === 'knowledge.deleteKnowledgeSource')) &&
        input.id &&
        input.knowledgeModelId
    ) {
        const source = await ctx.services.db.knowledge.getKnowledgeSource({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId, id: input.id });
        const links = await knowledgeVersionSources(ctx, input.knowledgeModelId);
        if ((source.connectionId && !links.has(source.connectionId)) || (input.connectionId && !links.has(input.connectionId))) forbidden();
        return;
    }
    if (action === 'report.component.refresh') await authorizeReportRead(ctx, allowed, raw);
    if (action.startsWith('artifact.') || action === 'chat.chart.refresh' || action === 'report.component.refresh') {
        const artifactId = input.artifactId ?? input.sourceArtifactId;
        if (!artifactId) forbidden();
        // An attachment is private to a conversation and has no database id to allowlist.
        if (auto && action === 'artifact.get' && !allowed.length) {
            const evidence = await ctx.services.db.works.inspectChatEvidence({
                organizationId: ctx.organizationId,
                userId: ctx.userId,
                workId: agentTurn.workId,
                requestId: agentTurn.requestId,
                artifactId,
            });
            if (evidence.attachmentSource && !evidence.connectionId) return;
        }
        const owner = action === 'artifact.get' && agentTurn ? await attachmentReadAccess(ctx) : { userId: ctx.userId };
        await ctx.services.db.artifacts.get({ organizationId: ctx.organizationId, ...owner, allowedIds: allowed, artifactId });
        return;
    }
    if (action === 'chart.runAnalysis') {
        const source = input.connectionId || ctx.currentConnectionId;
        if (!input.resultRef || (agent && !source) || (source && !allowed.includes(source))) forbidden();
        const ids = await ctx.services.db.organizations.resultSourceIds(ctx.organizationId, 'session', input.resultRef.sessionId);
        if (!ids.length || ids.some(id => !id || !allowed.includes(id)) || (agent && !ids.some(id => id === source))) forbidden();
        return;
    }
    if (action.startsWith('comparison.')) {
        if (input.comparisonId) await ctx.services.db.comparisons.get(ctx.organizationId, input.comparisonId, allowed);
        if (input.source || input.target) {
            if (!input.source || !input.target || !allowed.includes(input.source.connectionId) || !allowed.includes(input.target.connectionId)) forbidden();
        } else if (!input.comparisonId) forbidden();
        return;
    }
    if (action.startsWith('migration.')) {
        if (!input.source || !input.target || !allowed.includes(input.source.connectionId) || !allowed.includes(input.target.connectionId)) forbidden();
        const writable = allowedSources(ctx, 'write');
        if (writable && !writable.includes(input.target.connectionId)) forbidden();
        return;
    }
    if (
        [
            'knowledge.get',
            'knowledge.queryEntries',
            'knowledge.listDirectory',
            'knowledge.listConnectors',
            'knowledge.update',
            'knowledge.delete',
            'knowledge.listVerifiedQueries',
            'knowledge.listKnowledgeSources',
        ].includes(action) &&
        input.knowledgeModelId
    ) {
        const model = await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId });
        if (!model.dataSources.length || model.dataSources.some(source => !allowed.includes(source.connectionId))) forbidden();
        return;
    }
    if (agent && (action === 'knowledge.searchKnowledge' || action === 'knowledge.searchVerifiedQueries')) {
        if (!input.connectionId || !allowed.includes(input.connectionId)) forbidden();
        return;
    }
    if (agent && action === 'knowledge.getVerifiedQuery' && input.knowledgeModelId && input.id) {
        const query = await ctx.services.db.knowledge.getVerifiedQuery({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId, id: input.id });
        if (!query.sourceConnectionId || !allowed.includes(query.sourceConnectionId)) forbidden();
        return;
    }
    if (auto && action.startsWith('knowledge.')) return authorizeWorkKnowledge(ctx, allowed, action, raw);
    if (ctx.actor.type === 'user' && interactiveSourceActions.has(action)) return authorizeWorkKnowledge(ctx, allowed, action, raw);
    const resultId = action.startsWith('resultSet.') ? input.resultSetId : undefined;
    const sessionId = ['query.session.get', 'query.resultSets.list', 'query.resultSet.viewState.update'].includes(action) ? input.sessionId : undefined;
    if (resultId || sessionId) {
        const ids = await ctx.services.db.organizations.resultSourceIds(ctx.organizationId, resultId ? 'result' : 'session', (resultId ?? sessionId)!);
        if (!ids.length || ids.some(id => !id || !allowed.includes(id))) forbidden();
        return;
    }

    let id = (typeof input.connectionId === 'string' && input.connectionId.trim()) || ctx.currentConnectionId?.trim();
    if (action === 'connection.get') id = input.id;
    else if (action === 'table.export.create') id = input.plan?.source.connectionId;
    else if (action === 'ai.resultInsights' || action === 'ai.tableSummary') {
        if (input.connectionId && ctx.currentConnectionId && input.connectionId !== ctx.currentConnectionId) forbidden();
    } else if (
        !(
            action.startsWith('schema.') ||
            action.startsWith('table.') ||
            action.startsWith('savedQuery.') ||
            (agent && ['ai.savedQueryMetadata', 'ai.schemaExplanations', 'ai.schemaTags'].includes(action)) ||
            [
                'query.change',
                'query.execute',
                'query.readOnlyExecute',
                'query.explain',
                'query.cancel',
                'connection.connect',
                'tab.list',
                'tab.create',
                'tab.save',
                'tab.delete',
            ].includes(action)
        )
    ) {
        // Id-addressed resources need their own persisted provenance before they can
        // be exposed to a role with a bounded source directory.
        forbidden();
    }
    if (!id || !allowed.includes(id)) forbidden();
    if (['query.change', 'schema.renameTable', 'table.commitUpdates'].includes(action) && (!ctx.access.permissions.sql.write || !allowedSources(ctx, 'write')?.includes(id)))
        forbidden();
}

// History may be narrower than the current document. Check each immutable
// edition (including the saved SQL connection) against today's allowed links.
export async function knowledgeVersionSources(ctx: ActionContext<WebActionServices>, knowledgeModelId: string) {
    const model = await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId, forAnalysis: true });
    const allowed = allowedSources(ctx);
    const ids = model.dataSources.map(source => source.connectionId);
    if (allowed && (!ids.length || ids.some(id => !allowed.includes(id)))) forbidden();
    return new Map(model.dataSources.map(source => [source.connectionId, source.name]));
}
