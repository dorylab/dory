import { ActionError, isAgentActor, type ActionContext, type ActionId, type ActionPermissionRequirement } from '@dory/actions';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { verifiedWriteDatabases } from '@/lib/connection/work-write-target';
import { allowsKnowledgeModel } from '@/lib/server/knowledge-access';

import { normalizeConnectionTestPayload } from './domains/connection/payload';
import { allowedSources } from './source-access';
import type { WebActionServices } from './types';

export type AgentActionPolicy = {
    access: 'read' | 'write';
    mode: 'execute' | 'interactive';
    reason?: string;
    requiresConfirmation?: boolean;
};

const read: AgentActionPolicy = { access: 'read', mode: 'execute' };
const write: AgentActionPolicy = { access: 'write', mode: 'execute' };
const approve: AgentActionPolicy = { ...write, requiresConfirmation: true };
function handoff(reason: string, access: AgentActionPolicy['access'] = 'write'): AgentActionPolicy {
    return { access, mode: 'interactive', reason };
}
const sqlEditor = handoff('Use query.change for supported database changes. Review other SQL in the SQL console.');
const session = handoff('Open the original SQL or report workspace to use its active session.');
const review = handoff('Open Work to review this result. Only a person can certify a finding or accept a proposal.');
const localFiles = handoff('Select a local folder in Knowledge on the device that contains the files.');
const connectorSetup = handoff('Open Knowledge and authorize the connector and the content to share. Do not send credentials in chat.');
const connectorRead = handoff('Open the connector picker in Knowledge with the signed-in account.', 'read');

// Every registered id has an explicit decision. Risk alone misses low-risk mutations such
// as saving tabs and operations classified as UI reads that create exports or drafts.
export const agentActionPolicies: Partial<Record<ActionId, AgentActionPolicy>> = {
    'ai.fix-sql-error': read,
    'ai.optimize-performance': read,
    'ai.resultInsights': read,
    'ai.rewrite-sql': read,
    'ai.savedQueryMetadata': read,
    'ai.schemaExplanations': read,
    'ai.schemaTags': read,
    'ai.tabTitle': read,
    'ai.tableStatsInsights': read,
    'ai.tableSummary': read,
    'ai.to-aggregation': read,

    'artifact.chart.create': approve,
    'artifact.chart.update': approve,
    'artifact.delete': approve,
    'artifact.get': read,
    'artifact.list': read,
    'artifact.pin': approve,
    'artifact.rename': approve,
    'artifact.unpin': approve,

    'catalog.read': read,
    'catalog.search': read,
    'catalog.workspace': read,

    'chart.buildChartProfile': read,
    'chart.buildResultContext': read,
    'chart.runAnalysis': read,

    'chat.chart.refresh': handoff('Open the chart to preview and confirm a refreshed snapshot.'),
    'chat.chart.update': approve,

    'comparison.create': write,
    'comparison.dataPlan': handoff('Open Data Compare to select both tables and preview the plan.', 'read'),
    'comparison.dataRun': handoff('Open Data Compare to run the comparison.', 'read'),
    'comparison.delete': approve,
    'comparison.get': read,
    'comparison.list': read,
    'comparison.run.aiReview': write,
    'comparison.run.create': write,
    'comparison.run.get': read,
    'comparison.run.list': read,
    'comparison.update': write,

    'connection.connect': approve,
    'connection.create': approve,
    'connection.createLocalSample': approve,
    'connection.delete': approve,
    'connection.duplicate': approve,
    'connection.get': read,
    'connection.list': read,
    'connection.test': approve,
    'connection.update': approve,

    'knowledge.readMemory': handoff('Open Memory in the signed-in workspace.', 'read'),
    'knowledge.addObjects': handoff('Add objects in the data dictionary.', 'write'),
    'knowledge.removeObject': handoff('Remove the object in the data dictionary.', 'write'),
    'knowledge.objectModels': handoff('Open the object in Knowledge.', 'read'),
    'knowledge.searchObjects': handoff('Search the data dictionary in Knowledge.', 'read'),
    'knowledge.relinkObjectDocument': handoff('Review the original document in Knowledge.', 'write'),
    'knowledge.deleteObjectDocument': handoff('Manage the document in Knowledge.', 'write'),
    'knowledge.readObject': handoff('Open the table in Knowledge.', 'read'),
    'knowledge.listObjects': handoff('Open the data dictionary in Knowledge.', 'read'),
    'knowledge.describeObject': handoff('Open the table in Knowledge.', 'read'),
    'knowledge.saveObjectDocument': handoff('Edit the document in Knowledge.', 'write'),
    'knowledge.saveObjectMemory': handoff('Review the suggestion in Knowledge.', 'write'),
    'knowledge.deleteObjectMemory': handoff('Manage personal notes in Knowledge.', 'write'),
    'knowledge.memoryVersions': handoff('Open Memory in the signed-in workspace.', 'read'),
    'knowledge.saveMemory': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.restoreMemory': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.publishMemory': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.suggestMemory': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.listCandidates': handoff('Open the original analysis in the signed-in workspace.', 'read'),
    'knowledge.getCandidateDecision': handoff('Open the original analysis in the signed-in workspace.', 'read'),
    'knowledge.updateCandidate': review,
    'knowledge.candidateTargets': handoff('Choose a document in the signed-in workspace.', 'read'),
    'knowledge.previewCandidateMerge': review,
    'knowledge.confirmCandidateMerge': review,
    'knowledge.dismissMemory': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.previewMemoryLearning': handoff('Open Memory in the signed-in workspace.', 'read'),
    'knowledge.generateMemoryLearning': handoff('Open Memory in the signed-in workspace.', 'write'),
    'knowledge.listPlugins': connectorRead,
    'knowledge.resultTargets': handoff('Choose a knowledge base from the result in Work.', 'read'),
    'knowledge.metadata': connectorRead,
    'knowledge.inspectSchema': connectorSetup,
    'knowledge.scheduleSchema': connectorSetup,
    'knowledge.previewSchema': connectorRead,
    'knowledge.applySchema': review,
    'knowledge.saveResultDefinition': review,
    'knowledge.addDataSource': approve,
    'knowledge.beginDriveAuthorization': connectorSetup,
    'knowledge.changeDirectory': approve,
    'knowledge.collectQuery': approve,
    'knowledge.confirmProposal': review,
    'knowledge.connectDriveFolder': connectorSetup,
    'knowledge.create': approve,
    'knowledge.createDocumentBatch': approve,
    'knowledge.createDocumentGenerationTask': approve,
    'knowledge.createGitHubConnector': connectorSetup,
    'knowledge.createKnowledgeSource': approve,
    'knowledge.createLinearConnector': connectorSetup,
    'knowledge.createVerifiedQuery': approve,
    'knowledge.delete': approve,
    'knowledge.deleteConnector': approve,
    'knowledge.deleteKnowledgeSource': approve,
    'knowledge.deleteVerifiedQuery': approve,
    'knowledge.dismissProposal': approve,
    'knowledge.driveAuthorizationStatus': connectorRead,
    'knowledge.editGitHubSelection': connectorSetup,
    'knowledge.editSavedQuery': approve,
    'knowledge.generateDocumentDraft': read,
    'knowledge.get': read,
    'knowledge.getDocumentGenerationTask': read,
    'knowledge.getDriveSelection': connectorRead,
    'knowledge.getGitHubConnectorSetup': connectorRead,
    'knowledge.getKnowledgeSource': read,
    'knowledge.getLinearConnectorSetup': connectorRead,
    'knowledge.getNotionConnectorSetup': connectorRead,
    'knowledge.getProposal': read,
    'knowledge.getVerifiedQuery': read,
    'knowledge.getVersion': read,
    'knowledge.list': read,
    'knowledge.listConnectionQueries': read,
    'knowledge.listConnectors': read,
    'knowledge.listDirectory': read,
    'knowledge.listDocumentGenerationTasks': read,
    'knowledge.listDriveEntries': connectorRead,
    'knowledge.listDriveFolders': connectorRead,
    'knowledge.listGitHubDirectories': connectorRead,
    'knowledge.listGitHubEntries': connectorRead,
    'knowledge.listGitHubRepositories': connectorRead,
    'knowledge.listKnowledgeSources': read,
    'knowledge.listLinearProjects': connectorRead,
    'knowledge.listNotionPages': connectorRead,
    'knowledge.listQueryMembershipOptions': read,
    'knowledge.listQuerySources': read,
    'knowledge.listVerifiedQueries': read,
    'knowledge.listVersions': read,
    'knowledge.navigation': read,
    'knowledge.previewProposal': read,
    'knowledge.queryEntries': read,
    'knowledge.queryOptions': read,
    'knowledge.reconnectGitHubConnector': connectorSetup,
    'knowledge.removeDataSource': approve,
    'knowledge.replaceDataSources': approve,
    'knowledge.replaceQuerySources': approve,
    'knowledge.restoreVersion': approve,
    'knowledge.resumeDriveAuthorization': connectorSetup,
    'knowledge.retryDocumentGenerationTask': approve,
    'knowledge.retryProposal': approve,
    'knowledge.saveLinearApiKey': connectorSetup,
    'knowledge.saveNotionSelection': connectorSetup,
    'knowledge.saveNotionToken': connectorSetup,
    'knowledge.saveQuery': approve,
    'knowledge.searchDirectory': read,
    'knowledge.searchKnowledge': read,
    'knowledge.searchVerifiedQueries': read,
    'knowledge.syncConnector': approve,
    'knowledge.syncLocalFolder': localFiles,
    'knowledge.update': approve,
    'knowledge.updateKnowledgeSource': approve,
    'knowledge.updateLinearProjects': connectorSetup,
    'knowledge.updateQueryContent': approve,
    'knowledge.updateVerifiedQuery': approve,

    'migration.execute': approve,

    'query.auditSearch': read,
    'query.cancel': session,
    'query.change': approve,
    'query.execute': sqlEditor,
    'query.explain': handoff('Open the SQL console to inspect the execution plan.', 'read'),
    'query.readOnlyExecute': read,
    'query.resultSet.viewState.update': session,
    'query.resultSets.list': read,
    'query.session.get': read,

    'report.component.refresh': handoff('Open the report editor to refresh a result and review the component.'),
    'report.component.sources': read,
    'report.create': write,
    'report.evidence.candidates': read,
    'report.evidence.inspect': read,
    'report.evidence.references': read,
    'report.evidence.rows': read,
    'report.get': read,
    'report.explore': session,
    'report.refresh': session,
    'report.update': write,
    'report.updates.commit': approve,
    'report.updates.get': approve,
    'report.updates.save': approve,
    'report.workspace.analysis': approve,
    'report.workspace.apply': approve,
    'report.workspace.context': read,
    'report.workspace.details': read,
    'report.workspace.execute': session,
    'report.workspace.importResult': approve,
    'report.workspace.saveDraft': approve,
    'report.workspace.saveVersion': approve,
    'report.workspace.source': read,

    'resultSet.chart.read': read,
    'resultSet.export.create': approve,
    'resultSet.profile.read': read,
    'resultSet.rows.read': read,

    'savedQuery.create': write,
    'savedQuery.createFolder': write,
    'savedQuery.delete': write,
    'savedQuery.deleteFolder': write,
    'savedQuery.get': read,
    'savedQuery.list': read,
    'savedQuery.listFolders': read,
    'savedQuery.reorder': write,
    'savedQuery.reorderFolders': write,
    'savedQuery.update': write,
    'savedQuery.updateFolder': write,

    'schema.describeColumnFields': read,
    'schema.describeTable': read,
    'schema.get': read,
    'schema.getDatabaseSummary': read,
    'schema.getFunctionDetail': read,
    'schema.getGraph': read,
    'schema.getMySqlInstanceDiagnostics': handoff('Open Instance Diagnostics for the selected MySQL server.', 'read'),
    'schema.getMonitoringSummary': read,
    'schema.listDatabases': read,
    'schema.listExtensions': read,
    'schema.listFunctions': read,
    'schema.listMaterializedViews': read,
    'schema.listSchemas': read,
    'schema.listSequences': read,
    'schema.listTables': read,
    'schema.listViews': read,
    'schema.renameTable': approve,
    'schema.search': read,

    'tab.create': write,
    'tab.delete': write,
    'tab.list': read,
    'tab.save': write,

    'table.commitUpdates': sqlEditor,
    'table.export.cancel': approve,
    'table.export.create': approve,
    'table.export.list': read,
    'table.getDdl': read,
    'table.getIndexes': read,
    'table.getProfile': read,
    'table.getProperties': read,
    'table.getStats': read,
    'table.import.list': read,
    'table.preview': read,

    'work.finding.unverify': review,
    'work.finding.verify': review,
    'work.getSqlHandoff': read,
    'work.listSqlHandoffHistory': read,
    'work.prepareSqlHandoff': approve,
    'work.project.create': approve,
    'work.project.delete': approve,
    'work.project.get': read,
    'work.project.list': read,
    'work.project.update': approve,
    'work.runHandoffSql': approve,
};

export function getAgentActionPolicy(action: { id: ActionId }): AgentActionPolicy {
    return agentActionPolicies[action.id] ?? handoff('This operation has not been reviewed for agent execution.');
}

export function agentPermissionChecks(action: { id: ActionId; scopes?: string[] }) {
    const policy = getAgentActionPolicy(action);
    const needsWrite = policy.access === 'write' && !action.scopes?.some(scope => scope === 'write' || scope.endsWith(':write'));
    const scopes: string[] = [];
    const organization: ActionPermissionRequirement[] = [];
    if (action.id === 'comparison.run.aiReview') {
        scopes.push('comparisons:write');
        organization.push({ resource: 'comparison', action: 'write' });
    } else if (action.id === 'connection.test' || action.id === 'connection.connect') scopes.push('connections:write');
    else if (needsWrite) scopes.push('write');
    if (action.id === 'report.workspace.analysis' || action.id === 'report.updates.get') organization.push({ resource: 'report', action: 'write' });
    if (action.id === 'catalog.search' || action.id === 'catalog.read') organization.push({ resource: 'workspace', action: 'read' });
    if (action.id === 'chart.runAnalysis' || action.id === 'migration.execute') {
        scopes.push('query:read');
        organization.push({ resource: 'connection', action: 'read' }, { resource: 'sql', action: 'read' });
    }
    if (action.id === 'chart.runAnalysis') organization.push({ resource: 'data', action: 'read' });
    if (['ai.fix-sql-error', 'ai.optimize-performance', 'ai.rewrite-sql', 'ai.to-aggregation', 'ai.savedQueryMetadata'].includes(action.id)) {
        scopes.push('schema:read');
        organization.push({ resource: 'connection', action: 'read' });
    }
    if (action.id === 'schema.renameTable') {
        scopes.push('query:write', 'connections:read');
        organization.push({ resource: 'connection', action: 'read' }, { resource: 'data', action: 'read' }, { resource: 'sql', action: 'read' });
    }
    return {
        organization,
        scopes,
        requiresConfirmation: policy.requiresConfirmation,
    };
}

function reject(message: string): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', message, { status: 403 });
}

// These tools filter individual assets using the knowledge selection in their handlers.
const knowledgeDetail = new Set(['knowledge.searchKnowledge', 'knowledge.searchVerifiedQueries', 'knowledge.getKnowledgeSource', 'knowledge.getVerifiedQuery']);

// An external Work can have a knowledge source selection independent of its token.
// Narrow the context for both authorization and list handlers, which use allowedSources.
export function scopeKnowledgeContext(ctx: ActionContext<WebActionServices>, id: ActionId): ActionContext<WebActionServices> {
    const selected = ctx.services.knowledgeAccess?.connectionIds;
    if (!isAgentActor(ctx.actor.type) || !selected || !id.startsWith('knowledge.') || knowledgeDetail.has(id)) return ctx;
    const allowed = allowedSources(ctx);
    const allowedConnectionIds = selected.filter(source => !allowed || allowed.includes(source));
    return { ...ctx, actor: { ...ctx.actor, metadata: { ...ctx.actor.metadata, allowedConnectionIds } } };
}

export const connectionManagement = new Set([
    'connection.create',
    'connection.createLocalSample',
    'connection.test',
    'connection.update',
    'connection.delete',
    'connection.duplicate',
]);
export const reviewedDatabaseChanges = new Set(['migration.execute', 'schema.renameTable']);

export async function authorizeAgentResource(ctx: ActionContext<WebActionServices>, id: ActionId, input: unknown) {
    if (!isAgentActor(ctx.actor.type)) return;
    const args = input && typeof input === 'object' ? input : {};
    if (connectionManagement.has(id) && (allowedSources(ctx) || allowedSources(ctx, 'write'))) reject('Connection management requires an unrestricted source grant.');
    if (
        id === 'connection.create' &&
        'payload' in args &&
        args.payload &&
        typeof args.payload === 'object' &&
        'createLocalDatabase' in args.payload &&
        args.payload.createLocalDatabase
    ) {
        reject('Only an interactive user can choose a new local path. Use connection.createLocalSample for managed SQLite.');
    }
    if (id === 'connection.test' && 'payload' in args) {
        const { connection, identity } = normalizeConnectionTestPayload(args.payload);
        // A test request controls the destination. Never reuse stored TLS, SSH or identity credentials there.
        if (connection.id || ('id' in identity && identity.id)) reject('Use connection.connect to check a saved connection with its existing credentials.');
    }
    if (id.startsWith('report.') && 'reviewedEvidenceGroupIds' in args && Array.isArray(args.reviewedEvidenceGroupIds) && args.reviewedEvidenceGroupIds.length) {
        reject('Only a person can mark evidence as reviewed.');
    }
    if (id === 'report.workspace.saveDraft' && 'proseReviewed' in args && args.proseReviewed) reject('Only a person can mark prose as reviewed.');
    if (reviewedDatabaseChanges.has(id)) {
        const target = 'target' in args && args.target && typeof args.target === 'object' ? args.target : args;
        const connectionId = 'connectionId' in target ? target.connectionId : ctx.currentConnectionId;
        const writable = allowedSources(ctx, 'write');
        if (!connectionId || typeof connectionId !== 'string' || (writable && !writable.includes(connectionId))) reject('Write access to the target is required.');
        if ('dropExisting' in args && args.dropExisting) reject('Open Data Migration to review replacement of existing tables.');
        if (!ctx.services.agentTurn && !(await ctx.services.db.chat.writes.policy(ctx.organizationId)).writable) reject('AI database access is read-only.');
        const readable = allowedSources(ctx);
        if (readable && !readable.includes(connectionId)) reject('Read access to the target is required.');
        if ('identityId' in target && target.identityId) reject('Use the current execution identity.');
        if ('source' in args && args.source && typeof args.source === 'object') {
            const source = args.source;
            if ('identityId' in source && source.identityId) reject('Use the current execution identity.');
            if ('scope' in args && args.scope === 'instance') reject('Choose a single database or table scope.');
            if (
                !('connectionId' in source) ||
                typeof source.connectionId !== 'string' ||
                (readable && !readable.includes(source.connectionId)) ||
                !('database' in source) ||
                typeof source.database !== 'string' ||
                !isAnalysisDatabaseAllowed(ctx.services.analysisScope, source.connectionId, source.database)
            )
                reject('Choose an authorized source database.');
        }
        const database = 'database' in target ? target.database : null;
        if (typeof database !== 'string' || !isAnalysisDatabaseAllowed(ctx.services.analysisScope, connectionId, database)) reject('Choose an authorized target database.');
        if (ctx.services.agentTurn) {
            if (!ctx.services.workWrite && !ctx.services.approvedDatabaseRevision) reject('A Work database grant is required.');
        } else {
            const { entry, identity } = await ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, connectionId);
            const { databases } = await verifiedWriteDatabases(entry.instance, connectionId, [database]);
            if (identity.enabled === false || identity.status === 'disabled' || !databases.includes(database)) reject('No verified writable database for this identity.');
        }
    }

    const selection = ctx.services.knowledgeAccess;
    if (!id.startsWith('knowledge.') || !selection) return;
    if (selection.disabled) reject('Knowledge is disabled for this Work.');
    if (knowledgeDetail.has(id)) return;
    if (selection.modelId || selection.modelIds) {
        if (id === 'knowledge.saveQuery' && ('newModelName' in args || 'edit' in args)) reject('Use an existing selected knowledge base.');
        const models = 'knowledgeModelIds' in args && Array.isArray(args.knowledgeModelIds) ? [...args.knowledgeModelIds] : [];
        if ('knowledgeModelId' in args && args.knowledgeModelId) models.push(args.knowledgeModelId);
        if (!models.length || models.some(modelId => typeof modelId !== 'string' || !allowsKnowledgeModel(selection, modelId))) {
            reject('Choose a knowledge base within the selected Work scope.');
        }
    }
}
