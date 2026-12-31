import type { SyncRule } from '@dory/shared/utils/knowledge-sync-selection';
import { createHash } from 'node:crypto';
import type { CreatedDocument, DocumentTopic } from '@dory/shared/types/knowledge-document-draft';
import { getClient } from '@dory/database/postgres/client';
import {
    connections,
    knowledgeQuerySources,
    knowledgeConnectorItems,
    knowledgeConnectors,
    knowledgeConnectorSyncJobs,
    knowledgeDocumentBatches,
    knowledgeDocumentGenerationTasks,
    knowledgeFolders,
    knowledgeDriveAuthorizations,
    knowledgeDriveGrants,
    knowledgeGitHubGrants,
    knowledgeLinearCredentials,
    knowledgeModels,
    knowledgeAppSources,
    knowledgeModelSources,
    knowledgeSources,
    knowledgeVerifiedQueries,
    knowledgeQueryMemberships,
    savedQueries,
    savedQueryCollections,
    querySaveRequests,
    user,
    type KnowledgeSourceFormat,
    type SnapshotQueryContext,
} from '@dory/database/postgres/schemas';
import { PostgresSavedQueriesRepository, snapshotContext, updateQueryBody, type QueryDatabase } from '../sql-console/save-queries';
import { isPluginConnection } from '@getdory/app-protocol';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import { defaultKnowledgeRules } from '@dory/shared/utils/knowledge-rules';
import { knowledgeSearchTokens } from '@dory/shared/utils/knowledge-search';
import { knowledgeSourceDisplayName } from '@dory/shared/utils/knowledge-source-name';
import { and, asc, desc, eq, getTableColumns, getViewSelectedFields, exists, inArray, isNotNull, isNull, lt, lte, min, ne, notInArray, or, sql } from 'drizzle-orm';

import { assertDestination, KnowledgeDirectory, localDocument, lockDirectory } from './directory';
import { KnowledgeSchemaChecks } from './schema-checks';
import { KnowledgeDocumentGenerationStore } from './document-generation';
import { authorizedKnowledgeModel, availableDocument, searchDocuments, searchKnowledgeCatalog, type KnowledgeCatalogInput } from './search';
import { GitHubGrantStore } from './github-grants';
import { NotionKnowledgeStore } from './notion';
import { LinearKnowledgeStore } from './linear';

import { validateKnowledgeSource } from './validation';
import { KnowledgeWritebackStore } from './writeback';
import { KnowledgeMemoryStore } from './memory';
import { KnowledgeCandidateStore } from './candidates';
import { KnowledgeObjectStore } from './objects';
import { addInitialObject, type InitialObject } from './object-bindings';
import { createSourceVersion, amendSourceVersion, assertSourceLink } from './source-versions';

export type { MemoryHistoryRow } from './memory';
export { KNOWLEDGE_SOURCE_MAX_BYTES, validateKnowledgeSource } from './validation';
export const LINEAR_SYNC_INTERVAL_MS = 3600_000;

// Keep the GitHub snapshot wire names while treating paths as provider-stable IDs
// and SHAs as opaque content fingerprints for every provider.
export type KnowledgeConnectorSnapshot = {
    commitSha?: string;
    folders?: { id: string; parent: string; name: string }[];
    rootName?: string;
    files: Array<{
        path: string;
        sha: string;
        contentText: string;
        format?: KnowledgeSourceFormat;
        title?: string;
        sourceUrl?: string;
        projectId?: string;
        projectName?: string;
        folderTrail?: { id: string; name: string }[];
    }>;
};
export type KnowledgeModelDataSourceDetail = { connectionId: string; name: string; type: string; engine: string };
export type KnowledgeModelDetail = {
    id: string;
    organizationId: string;
    name: string;
    description: string | null;
    businessContextMd: string;
    dataSources: KnowledgeModelDataSourceDetail[];
    analysisRulesSourceId?: string | null;
    verifiedQueryCount: number;
    knowledgeSourceCount: number;
    createdAt: Date;
    updatedAt: Date;
};

async function recordDocumentUse(db: Pick<PostgresDBClient, 'select' | 'update'>, knowledgeModelId: string, userId: string, sourceIds: string[]) {
    await db
        .update(knowledgeDocumentBatches)
        .set({ firstPeerUseAt: new Date() })
        .where(
            and(
                eq(knowledgeDocumentBatches.knowledgeModelId, knowledgeModelId),
                ne(knowledgeDocumentBatches.createdBy, userId),
                isNull(knowledgeDocumentBatches.firstPeerUseAt),
                inArray(
                    knowledgeDocumentBatches.id,
                    db.select({ batch: knowledgeSources.generationBatchId }).from(knowledgeSources).where(inArray(knowledgeSources.id, sourceIds)),
                ),
            ),
        );
}

type KnowledgeDatabase = QueryDatabase & Pick<PostgresDBClient, 'selectDistinct' | 'selectDistinctOn'>;

async function lockQuerySource(tx: QueryDatabase, organizationId: string, connectionId: string, requireActive = false) {
    const table = isPluginConnection(connectionId) ? knowledgeAppSources : connections;
    const [connection] = await tx
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.id, connectionId), eq(table.organizationId, organizationId), requireActive && table === connections ? isNull(connections.deletedAt) : undefined))
        .for('share');
    if (!connection) throw new DatabaseError('Data source unavailable.', 404);
}

export class PostgresKnowledgeRepository {
    private db!: KnowledgeDatabase;

    get memory() {
        return new KnowledgeMemoryStore(this.db);
    }

    get candidates() {
        return new KnowledgeCandidateStore(this.db);
    }

    get objects() {
        return new KnowledgeObjectStore(this.db);
    }

    get writeback() {
        return new KnowledgeWritebackStore(this.db);
    }

    get directory() {
        return new KnowledgeDirectory(this.db);
    }

    get githubGrants() {
        return new GitHubGrantStore(this.db);
    }

    get notion() {
        return new NotionKnowledgeStore(this.db);
    }

    get linear() {
        return new LinearKnowledgeStore(this.db);
    }

    get schemaChecks() {
        return new KnowledgeSchemaChecks(this.db);
    }

    get documentGeneration() {
        return new KnowledgeDocumentGenerationStore(this.db);
    }

    async init(db?: KnowledgeDatabase) {
        const client = db ?? (await getClient());
        if (!client) throw new DatabaseError('Database connection failed', 500);
        this.db = client;
    }

    private assertInited() {
        if (!this.db) throw new DatabaseError('Database connection failed', 500);
    }

    // Called only with metadata from the authenticated host. The reference
    // satisfies knowledge-base FKs and can never be used as an SQL driver.
    async registerSnapshotSource(organizationId: string, source: { id: string; name: string; driverId: string }) {
        const { id, name, driverId } = source;
        const [registered] = await this.db
            .insert(knowledgeAppSources)
            .values({ id, organizationId, name, driverId })
            .onConflictDoUpdate({
                target: knowledgeAppSources.id,
                set: { name },
                setWhere: and(eq(knowledgeAppSources.organizationId, organizationId), eq(knowledgeAppSources.driverId, driverId)),
            })
            .returning({ id: knowledgeAppSources.id });
        if (!registered) throw new DatabaseError('Data source unavailable.', 404);
    }

    private async assertConnections(organizationId: string, connectionIds: string[]) {
        const uniqueIds = [...new Set(connectionIds)];
        if (!uniqueIds.length) throw new Error('Select at least one data source.');
        const rows = await this.db
            .select({ id: connections.id })
            .from(connections)
            .where(and(eq(connections.organizationId, organizationId), inArray(connections.id, uniqueIds)));
        if (uniqueIds.some(isPluginConnection)) {
            const apps = await this.db
                .select({ id: knowledgeAppSources.id })
                .from(knowledgeAppSources)
                .where(and(eq(knowledgeAppSources.organizationId, organizationId), inArray(knowledgeAppSources.id, uniqueIds)));
            rows.push(...apps);
        }
        if (rows.length !== uniqueIds.length) throw new Error('One or more data sources are unavailable.');
        return uniqueIds;
    }

    private async sourceDetails(modelIds: string[]) {
        if (!modelIds.length) return [];
        const rows = await this.db
            .select({
                knowledgeModelId: knowledgeModelSources.knowledgeModelId,
                connectionId: knowledgeModelSources.connectionId,
                name: sql<string>`coalesce(${connections.name}, ${knowledgeAppSources.name})`,
                type: sql<string>`coalesce(${connections.type}, ${knowledgeAppSources.driverId})`,
                engine: sql<string>`coalesce(${connections.engine}, ${knowledgeAppSources.driverId})`,
            })
            .from(knowledgeModelSources)
            .leftJoin(connections, eq(connections.id, knowledgeModelSources.nativeConnectionId))
            .leftJoin(knowledgeAppSources, eq(knowledgeAppSources.id, knowledgeModelSources.appConnectionId))
            .where(inArray(knowledgeModelSources.knowledgeModelId, modelIds));
        return rows;
    }

    private async touchModel(knowledgeModelId: string, tx: Pick<QueryDatabase, 'update'> = this.db) {
        await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, knowledgeModelId));
    }

    async listModels(input: {
        organizationId: string;
        knowledgeModelId?: string;
        knowledgeModelIds?: string[];
        forAnalysis?: boolean;
        query?: string | null;
        connectionId?: string | null;
    }): Promise<KnowledgeModelDetail[]> {
        this.assertInited();
        let rows = await this.db
            .select()
            .from(knowledgeModels)
            .where(
                and(
                    eq(knowledgeModels.organizationId, input.organizationId),
                    input.knowledgeModelId !== undefined ? eq(knowledgeModels.id, input.knowledgeModelId) : undefined,
                    input.knowledgeModelIds ? inArray(knowledgeModels.id, input.knowledgeModelIds) : undefined,
                    input.forAnalysis ? authorizedKnowledgeModel(this.db) : undefined,
                ),
            )
            .orderBy(desc(knowledgeModels.updatedAt));
        const dataSources = await this.sourceDetails(rows.map(row => row.id));
        if (input.connectionId) {
            const allowed = new Set(dataSources.filter(source => source.connectionId === input.connectionId).map(source => source.knowledgeModelId));
            rows = rows.filter(row => allowed.has(row.id));
        }
        const query = input.query?.trim().toLowerCase();
        if (query)
            rows = rows.filter(row =>
                `${row.name} ${row.description ?? ''} ${dataSources
                    .filter(source => source.knowledgeModelId === row.id)
                    .map(source => `${source.name} ${source.engine}`)
                    .join(' ')}`
                    .toLowerCase()
                    .includes(query),
            );
        const ids = rows.map(row => row.id);
        const verified = ids.length
            ? await this.db
                  .select({ knowledgeModelId: knowledgeVerifiedQueries.knowledgeModelId })
                  .from(knowledgeVerifiedQueries)
                  .where(inArray(knowledgeVerifiedQueries.knowledgeModelId, ids))
            : [];
        const sourceRows = ids.length
            ? await this.db
                  .select({ knowledgeModelId: knowledgeSources.knowledgeModelId, id: knowledgeSources.id, role: knowledgeSources.systemRole })
                  .from(knowledgeSources)
                  .where(and(inArray(knowledgeSources.knowledgeModelId, ids), isNull(knowledgeSources.objectTarget)))
            : [];
        return rows.map(row => {
            const modelDataSources = dataSources.filter(source => source.knowledgeModelId === row.id).map(({ knowledgeModelId: _, ...source }) => source);
            const verifiedQueryCount = verified.filter(queryRow => queryRow.knowledgeModelId === row.id).length;
            return {
                ...row,
                dataSources: modelDataSources,
                analysisRulesSourceId: sourceRows.find(source => source.knowledgeModelId === row.id && source.role === 'analysis_rules')?.id ?? null,
                verifiedQueryCount,
                knowledgeSourceCount: sourceRows.filter(source => source.knowledgeModelId === row.id).length,
            };
        });
    }

    async getModel(input: { organizationId: string; knowledgeModelId: string; forAnalysis?: boolean }) {
        const [found] = await this.listModels({ organizationId: input.organizationId, knowledgeModelId: input.knowledgeModelId, forAnalysis: input.forAnalysis });
        if (!found) throw new Error('Knowledge base not found.');
        return found;
    }

    async createModel(input: {
        analysisRules?: string;
        organizationId: string;
        name: string;
        description?: string | null;
        connectionIds: string[];
        initialObject?: InitialObject;
    }) {
        const connectionIds = await this.assertConnections(input.organizationId, input.connectionIds);
        const knowledgeModelId = await this.db.transaction(async tx => {
            const id = await this.insertModel(tx, input, connectionIds);
            if (input.initialObject) {
                await addInitialObject(tx, { organizationId: input.organizationId, knowledgeModelId: id }, input.initialObject.target.connectionId, input.initialObject);
            }
            return id;
        });
        return this.getModel({ organizationId: input.organizationId, knowledgeModelId });
    }

    private async insertModel(tx: QueryDatabase, input: { analysisRules?: string; organizationId: string; name: string; description?: string | null }, connectionIds: string[]) {
        const [model] = await tx
            .insert(knowledgeModels)
            .values({
                organizationId: input.organizationId,
                name: input.name.trim(),
                description: input.description?.trim() || null,
            })
            .returning({ id: knowledgeModels.id });
        const knowledgeModelId = model!.id;
        await tx.insert(knowledgeModelSources).values(connectionIds.map(connectionId => ({ knowledgeModelId, connectionId })));
        const rules = validateKnowledgeSource('RULES.md', input.analysisRules ?? defaultKnowledgeRules);
        await createSourceVersion(tx, { organizationId: input.organizationId, knowledgeModelId, systemRole: 'analysis_rules', ...rules }, { origin: 'created' });
        return knowledgeModelId;
    }

    async listAnalysisRuleCandidates(organizationId: string, connectionIds: string[] | null, modelId?: string | string[] | null, authorizedSourceIds?: string[] | null) {
        const modelIds = typeof modelId === 'string' ? [modelId] : modelId;
        if (connectionIds?.length === 0 || modelIds?.length === 0 || (!modelIds && !connectionIds)) return [];
        return this.db
            .select({ modelId: knowledgeModels.id, name: knowledgeModels.name, connectionId: knowledgeModelSources.connectionId, sourceId: knowledgeSources.id })
            .from(knowledgeModels)
            .innerJoin(knowledgeModelSources, eq(knowledgeModelSources.knowledgeModelId, knowledgeModels.id))
            .leftJoin(knowledgeSources, and(eq(knowledgeSources.knowledgeModelId, knowledgeModels.id), eq(knowledgeSources.systemRole, 'analysis_rules')))
            .where(
                and(
                    eq(knowledgeModels.organizationId, organizationId),
                    modelIds ? inArray(knowledgeModels.id, modelIds) : undefined,
                    authorizedKnowledgeModel(this.db, authorizedSourceIds),
                    connectionIds ? inArray(knowledgeModelSources.connectionId, connectionIds) : undefined,
                ),
            )
            .orderBy(knowledgeModels.id, knowledgeModelSources.connectionId);
    }

    async getAnalysisRules(organizationId: string, knowledgeModelId: string): Promise<{ id: string; contentText: string; currentRevision: number | null } | null> {
        const [document] = await this.db
            .select({ id: knowledgeSources.id, contentText: knowledgeSources.contentText, currentRevision: knowledgeSources.currentRevision })
            .from(knowledgeSources)
            .where(
                and(
                    eq(knowledgeSources.organizationId, organizationId),
                    eq(knowledgeSources.knowledgeModelId, knowledgeModelId),
                    eq(knowledgeSources.systemRole, 'analysis_rules'),
                ),
            );
        return document ?? null;
    }

    async updateModel(input: { organizationId: string; knowledgeModelId: string; name?: string; description?: string | null; businessContextMd?: string }) {
        await this.db
            .update(knowledgeModels)
            .set({
                ...(input.name !== undefined ? { name: input.name.trim() } : {}),
                ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
                businessContextMd: input.businessContextMd,
            })
            .where(and(eq(knowledgeModels.id, input.knowledgeModelId), eq(knowledgeModels.organizationId, input.organizationId)));
        return this.getModel(input);
    }

    async deleteModel(input: { organizationId: string; knowledgeModelId: string }) {
        await this.getModel(input);
        await this.db.delete(knowledgeModels).where(and(eq(knowledgeModels.id, input.knowledgeModelId), eq(knowledgeModels.organizationId, input.organizationId)));
    }

    async listQuerySources(input: { organizationId: string; knowledgeModelId: string; queryId: string }) {
        return this.db
            .select({ sourceId: knowledgeQuerySources.knowledgeSourceId, relationType: knowledgeQuerySources.relationType, connectionId: knowledgeSources.connectionId })
            .from(knowledgeQuerySources)
            .innerJoin(knowledgeSources, eq(knowledgeQuerySources.knowledgeSourceId, knowledgeSources.id))
            .where(
                and(
                    eq(knowledgeQuerySources.queryId, input.queryId),
                    eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId),
                    eq(knowledgeSources.organizationId, input.organizationId),
                ),
            );
    }

    async listSourceQueries(input: { organizationId: string; knowledgeModelId: string; id: string }) {
        return this.db
            .select({ queryId: knowledgeQuerySources.queryId, connectionId: knowledgeVerifiedQueries.sourceConnectionId })
            .from(knowledgeQuerySources)
            .innerJoin(
                knowledgeVerifiedQueries,
                and(eq(knowledgeVerifiedQueries.id, knowledgeQuerySources.queryId), eq(knowledgeVerifiedQueries.knowledgeModelId, knowledgeQuerySources.knowledgeModelId)),
            )
            .innerJoin(knowledgeSources, eq(knowledgeSources.id, knowledgeQuerySources.knowledgeSourceId))
            .where(
                and(
                    eq(knowledgeQuerySources.knowledgeSourceId, input.id),
                    eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId),
                    eq(knowledgeSources.organizationId, input.organizationId),
                ),
            );
    }

    async replaceQuerySources(input: { organizationId: string; knowledgeModelId: string; queryId: string; sourceIds: string[]; createdBy?: string | null }) {
        return this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const [query] = await tx
                .select({ id: knowledgeVerifiedQueries.id })
                .from(knowledgeVerifiedQueries)
                .where(and(eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId), eq(knowledgeVerifiedQueries.id, input.queryId)))
                .for('update');
            if (!query) throw new Error('Verified query not found.');
            await this.writeQuerySources(tx, input);
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, input.knowledgeModelId));
        });
    }

    private async writeQuerySources(
        tx: Pick<PostgresDBClient, 'select' | 'update' | 'insert' | 'delete'>,
        input: {
            knowledgeModelId: string;
            queryId: string;
            sourceIds: string[];
            createdBy?: string | null;
        },
    ) {
        const sourceIds = [...new Set(input.sourceIds)];
        if (sourceIds.length) {
            const sources = await tx
                .select({ id: knowledgeSources.id })
                .from(knowledgeSources)
                .where(and(eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId), inArray(knowledgeSources.id, sourceIds), isNull(knowledgeSources.objectTarget)));
            if (sources.length !== sourceIds.length) throw new Error('One or more knowledge sources are unavailable.');
        }
        const previous = await tx
            .select()
            .from(knowledgeQuerySources)
            .where(and(eq(knowledgeQuerySources.queryId, input.queryId), eq(knowledgeQuerySources.knowledgeModelId, input.knowledgeModelId)));
        await tx.delete(knowledgeQuerySources).where(and(eq(knowledgeQuerySources.queryId, input.queryId), eq(knowledgeQuerySources.knowledgeModelId, input.knowledgeModelId)));
        if (sourceIds.length) {
            const byId = new Map(previous.map(row => [row.knowledgeSourceId, row]));
            await tx.insert(knowledgeQuerySources).values(
                sourceIds.map(
                    id =>
                        byId.get(id) ?? {
                            knowledgeSourceId: id,
                            knowledgeModelId: input.knowledgeModelId,
                            queryId: input.queryId,
                            relationType: 'provided' as const,
                            createdBy: input.createdBy,
                        },
                ),
            );
            if (input.createdBy) await recordDocumentUse(tx, input.knowledgeModelId, input.createdBy, sourceIds);
        }
    }

    async addDataSource(input: { organizationId: string; knowledgeModelId: string; connectionId: string; initialObject?: InitialObject }) {
        await this.assertConnections(input.organizationId, [input.connectionId]);
        await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            await tx.insert(knowledgeModelSources).values({ knowledgeModelId: input.knowledgeModelId, connectionId: input.connectionId }).onConflictDoNothing();
            if (input.initialObject) await addInitialObject(tx, input, input.connectionId, input.initialObject);
            await this.touchModel(input.knowledgeModelId, tx);
        });
        return this.getModel(input);
    }

    async removeDataSource(input: { organizationId: string; knowledgeModelId: string; connectionId: string }) {
        const model = await this.getModel(input);
        if (model.dataSources.length <= 1) throw new Error('A knowledge base must have at least one data source.');
        const [query] = await this.db
            .select({ id: knowledgeVerifiedQueries.id })
            .from(knowledgeVerifiedQueries)
            .where(and(eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId), eq(knowledgeVerifiedQueries.sourceConnectionId, input.connectionId)))
            .limit(1);
        if (query) throw new Error('Remove verified queries that use this data source first.');
        // Dictionary entries stay tied to their object and become inaccessible
        // while unlinked. They are not ordinary files that can be reassigned.
        const [knowledgeSource] = await this.db
            .select({ id: knowledgeSources.id })
            .from(knowledgeSources)
            .where(and(eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId), eq(knowledgeSources.connectionId, input.connectionId), isNull(knowledgeSources.objectTarget)))
            .limit(1);
        if (knowledgeSource) throw new Error('Reassign knowledge sources that use this data source first.');
        await this.db
            .delete(knowledgeModelSources)
            .where(and(eq(knowledgeModelSources.knowledgeModelId, input.knowledgeModelId), eq(knowledgeModelSources.connectionId, input.connectionId)));
        await this.touchModel(input.knowledgeModelId);
        return this.getModel(input);
    }

    async replaceDataSources(input: { organizationId: string; knowledgeModelId: string; connectionIds: string[] }) {
        const model = await this.getModel(input);
        const connectionIds = await this.assertConnections(input.organizationId, input.connectionIds);
        const nextIds = new Set(connectionIds);
        const removedIds = model.dataSources.map(source => source.connectionId).filter(connectionId => !nextIds.has(connectionId));

        for (const connectionId of removedIds) {
            const [query] = await this.db
                .select({ id: knowledgeVerifiedQueries.id })
                .from(knowledgeVerifiedQueries)
                .where(and(eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId), eq(knowledgeVerifiedQueries.sourceConnectionId, connectionId)))
                .limit(1);
            if (query) throw new Error('Remove verified queries that use this data source first.');
            const [knowledgeSource] = await this.db
                .select({ id: knowledgeSources.id })
                .from(knowledgeSources)
                .where(and(eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId), eq(knowledgeSources.connectionId, connectionId), isNull(knowledgeSources.objectTarget)))
                .limit(1);
            if (knowledgeSource) throw new Error('Reassign knowledge sources that use this data source first.');
        }

        await this.db
            .insert(knowledgeModelSources)
            .values(connectionIds.map(connectionId => ({ knowledgeModelId: input.knowledgeModelId, connectionId })))
            .onConflictDoNothing();
        if (removedIds.length) {
            await this.db
                .delete(knowledgeModelSources)
                .where(and(eq(knowledgeModelSources.knowledgeModelId, input.knowledgeModelId), inArray(knowledgeModelSources.connectionId, removedIds)));
        }
        await this.touchModel(input.knowledgeModelId);
        return this.getModel(input);
    }

    async listKnowledgeSources(input: { organizationId: string; knowledgeModelId: string; connectionId?: string | null }) {
        await this.getModel(input);
        const conditions = [
            eq(knowledgeSources.organizationId, input.organizationId),
            eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId),
            isNull(knowledgeSources.objectTarget),
        ];
        if (input.connectionId) conditions.push(or(isNull(knowledgeSources.connectionId), eq(knowledgeSources.connectionId, input.connectionId))!);
        const rows = await this.db
            .select({
                id: knowledgeSources.id,
                organizationId: knowledgeSources.organizationId,
                knowledgeModelId: knowledgeSources.knowledgeModelId,
                connectionId: knowledgeSources.connectionId,
                currentRevision: knowledgeSources.currentRevision,
                folderId: knowledgeSources.folderId,
                projectId: knowledgeConnectorItems.projectId,
                projectName: knowledgeConnectorItems.projectName,
                systemRole: knowledgeSources.systemRole,
                fileName: knowledgeSources.fileName,
                format: knowledgeSources.format,
                byteSize: knowledgeSources.byteSize,
                createdBy: knowledgeSources.createdBy,
                createdAt: knowledgeSources.createdAt,
                updatedAt: knowledgeSources.updatedAt,
                connectorId: knowledgeConnectorItems.connectorId,
                connectorProvider: knowledgeConnectors.provider,
                remotePath: knowledgeConnectorItems.remotePath,
                remoteTitle: knowledgeConnectorItems.remoteTitle,
                folderTrail: knowledgeConnectorItems.folderTrail,
                sourceUrl: knowledgeConnectorItems.sourceUrl,
            })
            .from(knowledgeSources)
            .leftJoin(knowledgeConnectorItems, eq(knowledgeConnectorItems.knowledgeSourceId, knowledgeSources.id))
            .leftJoin(knowledgeConnectors, eq(knowledgeConnectors.id, knowledgeConnectorItems.connectorId))
            .where(and(...conditions))
            .orderBy(desc(knowledgeSources.updatedAt));
        return rows.map(source => ({ ...source, fileName: knowledgeSourceDisplayName(source) }));
    }

    async searchKnowledgeSources(input: { organizationId: string; knowledgeModelId: string; connectionId?: string; query: string; limit?: number | null }) {
        const model = await this.getModel(input);
        if (input.connectionId && !model.dataSources.some(source => source.connectionId === input.connectionId))
            throw new Error('This data source is not linked to the selected knowledge base.');
        const rows = await searchDocuments(
            this.db,
            input.organizationId,
            [input.knowledgeModelId],
            input.connectionId ? [input.connectionId] : null,
            knowledgeSearchTokens(input.query),
        );
        return rows
            .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
            .slice(0, input.limit === null ? undefined : (input.limit ?? 10))
            .map(({ id, fileName, format, connectionId, sourceUrl, excerpt, score }) => ({ id, fileName, format, connectionId, sourceUrl, excerpt: excerpt.trim(), score }));
    }

    searchCatalog(input: KnowledgeCatalogInput) {
        return searchKnowledgeCatalog(this.db, input);
    }

    async getKnowledgeSource(input: { organizationId: string; knowledgeModelId: string; id: string }) {
        await this.getModel(input);
        const [source] = await this.db
            .select({
                id: knowledgeSources.id,
                organizationId: knowledgeSources.organizationId,
                knowledgeModelId: knowledgeSources.knowledgeModelId,
                connectionId: knowledgeSources.connectionId,
                currentRevision: knowledgeSources.currentRevision,
                folderId: knowledgeSources.folderId,
                projectId: knowledgeConnectorItems.projectId,
                projectName: knowledgeConnectorItems.projectName,
                generationBatchId: knowledgeSources.generationBatchId,
                systemRole: knowledgeSources.systemRole,
                fileName: knowledgeSources.fileName,
                format: knowledgeSources.format,
                contentText: knowledgeSources.contentText,
                byteSize: knowledgeSources.byteSize,
                createdBy: knowledgeSources.createdBy,
                createdAt: knowledgeSources.createdAt,
                updatedAt: knowledgeSources.updatedAt,
                connectorId: knowledgeConnectorItems.connectorId,
                connectorProvider: knowledgeConnectors.provider,
                remotePath: knowledgeConnectorItems.remotePath,
                remoteTitle: knowledgeConnectorItems.remoteTitle,
                folderTrail: knowledgeConnectorItems.folderTrail,
                remoteRevision: knowledgeConnectorItems.remoteSha,
                sourceUrl: knowledgeConnectorItems.sourceUrl,
            })
            .from(knowledgeSources)
            .leftJoin(knowledgeConnectorItems, eq(knowledgeConnectorItems.knowledgeSourceId, knowledgeSources.id))
            .leftJoin(knowledgeConnectors, eq(knowledgeConnectors.id, knowledgeConnectorItems.connectorId))
            .where(
                and(
                    eq(knowledgeSources.id, input.id),
                    eq(knowledgeSources.organizationId, input.organizationId),
                    eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId),
                    availableDocument(this.db),
                ),
            )
            .limit(1);
        if (!source) throw new Error('Knowledge source not found.');
        return { ...source, fileName: knowledgeSourceDisplayName(source) };
    }

    private async assertKnowledgeSourceConnection(model: KnowledgeModelDetail, connectionId?: string | null) {
        if (connectionId && !model.dataSources.some(source => source.connectionId === connectionId)) {
            throw new Error('The selected data source is not linked to this knowledge base.');
        }
    }

    async documentGenerationContext(input: { organizationId: string; knowledgeModelId: string; connectionId: string; documentIds: string[]; queryIds: string[] }) {
        const source = await this.schemaChecks.source(input);
        if (!source) throw new Error('Choose a linked data source.');
        const [documents, queries] = await Promise.all([
            input.documentIds.length
                ? this.db
                      .select({
                          id: knowledgeSources.id,
                          fileName: knowledgeSources.fileName,
                          content: sql<string>`left(${knowledgeSources.contentText}, 150001)`,
                          remoteTitle: knowledgeConnectorItems.remoteTitle,
                          remotePath: knowledgeConnectorItems.remotePath,
                          connectorProvider: knowledgeConnectors.provider,
                          connectorId: knowledgeConnectorItems.connectorId,
                      })
                      .from(knowledgeSources)
                      .leftJoin(knowledgeConnectorItems, eq(knowledgeConnectorItems.knowledgeSourceId, knowledgeSources.id))
                      .leftJoin(knowledgeConnectors, eq(knowledgeConnectors.id, knowledgeConnectorItems.connectorId))
                      .where(
                          and(
                              eq(knowledgeSources.organizationId, input.organizationId),
                              eq(knowledgeSources.knowledgeModelId, input.knowledgeModelId),
                              inArray(knowledgeSources.id, input.documentIds),
                              availableDocument(this.db),
                          ),
                      )
                : [],
            input.queryIds.length
                ? this.db
                      .select({
                          id: knowledgeVerifiedQueries.id,
                          title: knowledgeVerifiedQueries.title,
                          content: sql<string>`left(concat_ws(E'\n', ${knowledgeVerifiedQueries.question}, ${knowledgeVerifiedQueries.description}, ${knowledgeVerifiedQueries.sql}), 150001)`,
                          connectionName: sql<string>`coalesce(${connections.name}, ${knowledgeAppSources.name})`,
                      })
                      .from(knowledgeVerifiedQueries)
                      .leftJoin(connections, and(eq(knowledgeVerifiedQueries.sourceConnectionId, connections.id), eq(connections.organizationId, input.organizationId)))
                      .leftJoin(
                          knowledgeAppSources,
                          and(eq(knowledgeVerifiedQueries.sourceConnectionId, knowledgeAppSources.id), eq(knowledgeAppSources.organizationId, input.organizationId)),
                      )
                      .where(and(eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId), inArray(knowledgeVerifiedQueries.id, input.queryIds)))
                : [],
        ]);
        if (documents.length !== new Set(input.documentIds).size || queries.length !== new Set(input.queryIds).size)
            throw new Error('A selected reference is no longer available.');
        return {
            source,
            references: [
                ...documents.map(d => ({ id: d.id, kind: 'document' as const, title: knowledgeSourceDisplayName(d), text: d.content })),
                ...queries.map(q => ({ id: q.id, kind: 'query' as const, title: q.title + ' · ' + q.connectionName, text: q.content })),
            ],
        };
    }

    async createDocumentBatch(input: {
        organizationId: string;
        knowledgeModelId: string;
        connectionId: string;
        folderId: string | null;
        batchId: string;
        taskId?: string;
        createdBy: string;
        elapsedMs: number;
        topics: DocumentTopic[];
    }) {
        const started = Date.now();
        return this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const { knowledgeModelId, organizationId, connectionId, createdBy } = input;
            if (input.taskId) {
                const [task] = await tx
                    .select()
                    .from(knowledgeDocumentGenerationTasks)
                    .where(
                        and(
                            eq(knowledgeDocumentGenerationTasks.id, input.taskId),
                            eq(knowledgeDocumentGenerationTasks.organizationId, organizationId),
                            eq(knowledgeDocumentGenerationTasks.createdBy, createdBy),
                            eq(knowledgeDocumentGenerationTasks.knowledgeModelId, knowledgeModelId),
                        ),
                    )
                    .for('update');
                if (!task || task.id !== input.batchId || task.input.connectionId !== connectionId || !['ready', 'saved'].includes(task.status))
                    throw new Error('Invalid document generation task.');
            }
            const [existing] = await tx.select().from(knowledgeDocumentBatches).where(eq(knowledgeDocumentBatches.id, input.batchId));
            if (existing) {
                if (existing.knowledgeModelId !== knowledgeModelId || existing.createdBy !== createdBy) throw new Error('Invalid batch.');
                return existing.documents;
            }
            const [link] = await tx
                .select()
                .from(knowledgeModelSources)
                .where(and(eq(knowledgeModelSources.knowledgeModelId, knowledgeModelId), eq(knowledgeModelSources.connectionId, connectionId)))
                .for('share');
            if (!link) throw new Error('The data source is no longer linked to this knowledge base.');
            const documents: CreatedDocument[] = [];
            await tx.insert(knowledgeDocumentBatches).values({ id: input.batchId, knowledgeModelId, createdBy, elapsedMs: input.elapsedMs });
            for (const topic of input.topics) {
                const name = topic.name.trim();
                if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || !topic.documents.length) throw new Error('Invalid topic folder.');
                const [existingFolder] = await tx
                    .select({ id: knowledgeFolders.id })
                    .from(knowledgeFolders)
                    .where(
                        and(
                            eq(knowledgeFolders.knowledgeModelId, knowledgeModelId),
                            eq(knowledgeFolders.name, name),
                            input.folderId === null ? isNull(knowledgeFolders.parentId) : eq(knowledgeFolders.parentId, input.folderId),
                        ),
                    );
                await assertDestination(tx, knowledgeModelId, input.folderId, name, existingFolder?.id);
                const folder =
                    existingFolder ?? (await tx.insert(knowledgeFolders).values({ knowledgeModelId, parentId: input.folderId, name }).returning({ id: knowledgeFolders.id }))[0];
                for (const doc of topic.documents) {
                    const value = validateKnowledgeSource(doc.fileName, doc.contentText);
                    if (value.format !== 'markdown') throw new Error('Choose a Markdown file name.');
                    await assertDestination(tx, knowledgeModelId, folder.id, value.fileName);
                    const file = await createSourceVersion(
                        tx,
                        {
                            ...value,
                            organizationId,
                            knowledgeModelId,
                            connectionId,
                            createdBy,
                            folderId: folder.id,
                            generationBatchId: input.batchId,
                            schemaEvidence: { ...doc.evidence, connectionId },
                        },
                        { origin: 'generated', createdBy },
                    );
                    documents.push({ id: file.sourceId, folderId: folder.id });
                }
            }
            if (!documents.length) throw new Error('Select a document.');
            // Re-read the new selection on next use, including if a previous inspection was in flight.
            await tx
                .update(knowledgeModelSources)
                .set({ schemaCheckedAt: null, schemaLeaseToken: null, schemaLeaseExpiresAt: null })
                .where(and(eq(knowledgeModelSources.knowledgeModelId, knowledgeModelId), eq(knowledgeModelSources.connectionId, connectionId)));
            if (input.taskId)
                await tx
                    .update(knowledgeDocumentGenerationTasks)
                    .set({
                        status: 'saved',
                        phase: 'saved',
                        documents,
                        folderId: input.folderId,
                        updatedAt: new Date(),
                    })
                    .where(eq(knowledgeDocumentGenerationTasks.id, input.taskId));
            const citations = input.topics.flatMap(topic => topic.documents.flatMap(doc => doc.evidence.references.filter(ref => ref.kind === 'document').map(ref => ref.id)));
            if (citations.length) await recordDocumentUse(tx, knowledgeModelId, createdBy, citations);
            const elapsedMs = Math.min(2147483647, input.elapsedMs + Math.max(0, Date.now() - started));
            await tx.update(knowledgeDocumentBatches).set({ documents, elapsedMs }).where(eq(knowledgeDocumentBatches.id, input.batchId));
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, knowledgeModelId));
            return documents;
        });
    }

    async recordDocumentUse(knowledgeModelId: string, userId: string, sourceIds: string[]) {
        return recordDocumentUse(this.db, knowledgeModelId, userId, sourceIds);
    }

    async createKnowledgeSource(input: {
        organizationId: string;
        knowledgeModelId: string;
        fileName: string;
        contentText: string;
        connectionId?: string | null;
        folderId?: string | null;
        createdBy?: string | null;
    }) {
        const model = await this.getModel(input);
        await this.assertKnowledgeSourceConnection(model, input.connectionId);
        const value = validateKnowledgeSource(input.fileName, input.contentText);
        const id = await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const folderId = input.folderId ?? null;
            if (folderId && value.format !== 'markdown') throw new Error('Choose a Markdown document for this folder.');
            await assertDestination(tx, model.id, folderId, value.fileName);
            const record = {
                organizationId: input.organizationId,
                knowledgeModelId: model.id,
                folderId,
                connectionId: input.connectionId || null,
                createdBy: input.createdBy || null,
                ...value,
            };
            let sourceId: string;
            if (value.format === 'markdown') {
                const version = await createSourceVersion(tx, record, { origin: 'created', createdBy: input.createdBy });
                sourceId = version.sourceId;
            } else {
                await assertSourceLink(tx, record, record.connectionId);
                const [source] = await tx.insert(knowledgeSources).values(record).returning({ id: knowledgeSources.id });
                sourceId = source!.id;
            }
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, model.id));
            return sourceId;
        });
        return this.getKnowledgeSource({ ...input, id });
    }

    async updateKnowledgeSource(input: {
        organizationId: string;
        knowledgeModelId: string;
        id: string;
        expectedRevision?: number;
        updatedBy?: string | null;
        contentText: string;
        connectionId?: string | null;
        folderId?: string | null;
    }) {
        const model = await this.getModel(input);
        await this.assertKnowledgeSourceConnection(model, input.connectionId);
        await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const existing = await localDocument(tx, model.id, input.id);
            if (existing.format !== 'markdown') throw new Error('This knowledge source is read-only.');
            if (existing.systemRole && (input.folderId || input.connectionId)) throw new Error('Analysis rules apply to the entire knowledge base and must stay in its root.');
            const value = validateKnowledgeSource(existing.fileName, input.contentText);
            if (input.folderId !== undefined) {
                if (input.folderId && value.format !== 'markdown') throw new Error('Choose a Markdown document for this folder.');
                await assertDestination(tx, model.id, input.folderId, existing.fileName, existing.id);
            }
            await amendSourceVersion(tx, { ...input, sourceId: input.id }, input, { origin: 'manual', createdBy: input.updatedBy });
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, model.id));
        });
        return this.getKnowledgeSource(input);
    }

    async deleteKnowledgeSource(input: { organizationId: string; knowledgeModelId: string; id: string }) {
        await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const source = await localDocument(tx, input.knowledgeModelId, input.id);
            if (source.systemRole) throw new Error('Analysis rules cannot be deleted individually.');
            await tx.delete(knowledgeSources).where(eq(knowledgeSources.id, source.id));
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, input.knowledgeModelId));
        });
    }

    async beginDriveAuthorization(input: typeof knowledgeDriveAuthorizations.$inferInsert) {
        await this.getModel(input);
        await this.db.transaction(async tx => {
            await tx.delete(knowledgeDriveAuthorizations).where(lte(knowledgeDriveAuthorizations.expiresAt, new Date()));
            await tx.insert(knowledgeDriveAuthorizations).values(input);
        });
    }

    async clearExpiredDriveAuthorizations() {
        await this.db.delete(knowledgeDriveAuthorizations).where(lte(knowledgeDriveAuthorizations.expiresAt, new Date()));
    }

    async claimDriveCallback(state: string) {
        const [session] = await this.db
            .update(knowledgeDriveAuthorizations)
            .set({ state: null })
            .where(and(eq(knowledgeDriveAuthorizations.state, state), sql`${knowledgeDriveAuthorizations.expiresAt} > now()`))
            .returning();
        if (!session) throw new Error('Google authorization expired. Start again.');
        return session;
    }

    async finishDriveCallback(id: string, refreshTokenEncrypted: string | null) {
        await this.db.transaction(async tx => {
            const [session] = await tx.update(knowledgeDriveAuthorizations).set({ refreshTokenEncrypted, verifier: '' }).where(eq(knowledgeDriveAuthorizations.id, id)).returning();
            if (session?.browserId && refreshTokenEncrypted) {
                const { organizationId, userId, browserId } = session;
                const grants = knowledgeDriveGrants;
                await tx
                    .insert(grants)
                    .values({ organizationId, userId, browserId, refreshTokenEncrypted })
                    .onConflictDoUpdate({ target: [grants.organizationId, grants.userId, grants.browserId], set: { refreshTokenEncrypted } });
            }
        });
    }

    async rememberLegacyDriveAuthorization(session: typeof knowledgeDriveAuthorizations.$inferSelect, browserId: string) {
        if (session.browserId || !session.refreshTokenEncrypted) return;
        const { id, organizationId, userId, refreshTokenEncrypted } = session;
        const table = knowledgeDriveAuthorizations;
        await this.db.transaction(async tx => {
            const [claimed] = await tx
                .update(table)
                .set({ browserId })
                .where(and(eq(table.id, id), isNull(table.browserId), sql`${table.expiresAt} > now()`))
                .returning({ id: table.id });
            if (claimed) await tx.insert(knowledgeDriveGrants).values({ organizationId, userId, browserId, refreshTokenEncrypted }).onConflictDoNothing();
        });
    }

    async resumeDriveAuthorization(input: { organizationId: string; userId: string; browserId: string; knowledgeModelId: string; id: string; expiresAt: Date }) {
        await this.getModel(input);
        const grants = knowledgeDriveGrants;
        return this.db.transaction(async tx => {
            const [grant] = await tx
                .select({ token: grants.refreshTokenEncrypted })
                .from(grants)
                .where(and(eq(grants.organizationId, input.organizationId), eq(grants.userId, input.userId), eq(grants.browserId, input.browserId)));
            if (!grant) return null;
            await tx.insert(knowledgeDriveAuthorizations).values({ ...input, verifier: '', refreshTokenEncrypted: grant.token });
            return input.id;
        });
    }

    async forgetRevokedDriveGrant(session: typeof knowledgeDriveAuthorizations.$inferSelect) {
        if (!session.browserId || !session.refreshTokenEncrypted) return;
        const grants = knowledgeDriveGrants;
        await this.db
            .delete(grants)
            .where(
                and(
                    eq(grants.organizationId, session.organizationId),
                    eq(grants.userId, session.userId),
                    eq(grants.browserId, session.browserId),
                    eq(grants.refreshTokenEncrypted, session.refreshTokenEncrypted),
                ),
            );
    }

    async getDriveAuthorization(input: { id: string; organizationId: string; knowledgeModelId: string; userId: string }) {
        const table = knowledgeDriveAuthorizations;
        const [session] = await this.db
            .select()
            .from(table)
            .where(
                and(
                    eq(table.id, input.id),
                    eq(table.organizationId, input.organizationId),
                    eq(table.knowledgeModelId, input.knowledgeModelId),
                    eq(table.userId, input.userId),
                    sql`${table.expiresAt} > now()`,
                ),
            );
        if (!session) throw new Error('Google authorization expired. Start again.');
        return session;
    }

    async connectDriveFolder(input: {
        id: string;
        organizationId: string;
        knowledgeModelId: string;
        userId: string;
        folderId: string;
        name: string;
        connectorId?: string;
        syncSelection?: SyncRule[];
        revision?: number;
    }) {
        const table = knowledgeDriveAuthorizations;
        return this.db.transaction(async tx => {
            const [session] = await tx
                .delete(table)
                .where(
                    and(
                        eq(table.id, input.id),
                        eq(table.organizationId, input.organizationId),
                        eq(table.knowledgeModelId, input.knowledgeModelId),
                        eq(table.userId, input.userId),
                        sql`${table.expiresAt} > now()`,
                    ),
                )
                .returning();
            if (!session?.refreshTokenEncrypted) throw new Error('Google authorization expired. Start again.');
            if (input.connectorId) {
                const [connector] = await tx
                    .update(knowledgeConnectors)
                    .set({
                        driveRefreshTokenEncrypted: session.refreshTokenEncrypted,
                        driveAuthorizedBy: input.userId,
                        syncSelection: input.syncSelection,
                        displayName: input.name,
                        configRevision: sql`${knowledgeConnectors.configRevision} + 1`,
                        status: 'pending',
                        lastError: null,
                    })
                    .where(
                        and(
                            eq(knowledgeConnectors.id, input.connectorId),
                            eq(knowledgeConnectors.organizationId, input.organizationId),
                            eq(knowledgeConnectors.knowledgeModelId, input.knowledgeModelId),
                            eq(knowledgeConnectors.provider, 'drive'),
                            eq(knowledgeConnectors.driveFolderId, input.folderId),
                            sql`coalesce(${knowledgeConnectors.driveAuthorizedBy}, ${knowledgeConnectors.createdBy}) = ${input.userId}`,
                            input.syncSelection ? eq(knowledgeConnectors.driveAuthorizedBy, input.userId) : undefined,
                            input.revision === undefined ? undefined : eq(knowledgeConnectors.configRevision, input.revision),
                        ),
                    )
                    .returning({ id: knowledgeConnectors.id });
                if (!connector) throw new Error('The original Drive folder must be accessible to reconnect.');
                await tx
                    .update(knowledgeConnectorSyncJobs)
                    .set({ status: 'failed', leaseToken: null, error: 'Google authorization changed.' })
                    .where(and(eq(knowledgeConnectorSyncJobs.connectorId, connector.id), inArray(knowledgeConnectorSyncJobs.status, ['queued', 'running'])));
                await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id, requestedBy: input.userId });
                return connector;
            }
            const [connector] = await tx
                .insert(knowledgeConnectors)
                .values({
                    provider: 'drive',
                    nextSyncAt: new Date(Date.now() + LINEAR_SYNC_INTERVAL_MS),
                    driveFolderId: input.folderId,
                    driveAuthorizedBy: input.userId,
                    syncSelection: input.syncSelection,
                    displayName: input.name,
                    driveRefreshTokenEncrypted: session.refreshTokenEncrypted,
                    knowledgeModelId: input.knowledgeModelId,
                    organizationId: input.organizationId,
                    createdBy: input.userId,
                })
                .returning({ id: knowledgeConnectors.id });
            await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id, requestedBy: input.userId });
            return connector;
        });
    }

    async listConnectors(input: { organizationId: string; knowledgeModelId: string }) {
        await this.getModel(input);
        const { driveRefreshTokenEncrypted: _token, syncedFolders: _folders, ...columns } = getTableColumns(knowledgeConnectors);
        const rows = await this.db
            .select(columns)
            .from(knowledgeConnectors)
            .where(and(eq(knowledgeConnectors.organizationId, input.organizationId), eq(knowledgeConnectors.knowledgeModelId, input.knowledgeModelId)))
            .orderBy(desc(knowledgeConnectors.updatedAt));
        const linearIds = rows.filter(row => row.provider === 'linear').map(row => row.id);
        if (!linearIds.length) return rows;
        const projects = await this.db
            .selectDistinct({ connectorId: knowledgeConnectorItems.connectorId, id: knowledgeConnectorItems.projectId, name: knowledgeConnectorItems.projectName })
            .from(knowledgeConnectorItems)
            .where(inArray(knowledgeConnectorItems.connectorId, linearIds));
        const labels = new Map(projects.map(project => [project.connectorId + '/' + project.id, project.name]));
        return rows.map(row => (row.provider === 'linear' ? { ...row, projectNames: row.projectIds.map(id => labels.get(row.id + '/' + id) ?? id) } : row));
    }

    async getConnector(input: { organizationId: string; connectorId: string }) {
        const [connector] = await this.db
            .select()
            .from(knowledgeConnectors)
            .where(and(eq(knowledgeConnectors.organizationId, input.organizationId), eq(knowledgeConnectors.id, input.connectorId)))
            .limit(1);
        if (!connector) throw new Error('Knowledge connector not found.');
        return connector;
    }

    async getConnectorById(connectorId: string) {
        const [connector] = await this.db.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, connectorId)).limit(1);
        if (!connector) throw new Error('Knowledge connector not found.');
        return connector;
    }

    async createConnector(input: {
        organizationId: string;
        knowledgeModelId: string;
        installationId: string;
        desktopGrantId?: string;
        repositoryId: string;
        repositoryFullName: string;
        defaultBranch: string;
        syncSelection?: SyncRule[];
        rootPath: string;
        createdBy: string;
    }) {
        await this.getModel(input);
        return this.db.transaction(async tx => {
            const { desktopGrantId, ...values } = input;
            const [connector] = await tx
                .insert(knowledgeConnectors)
                .values({ ...values, provider: 'github', rootPath: input.rootPath.replace(/^\/+|\/+$/g, '') })
                .returning();
            if (desktopGrantId) {
                const grant = knowledgeGitHubGrants;
                const [linked] = await tx
                    .update(grant)
                    .set({ connectorId: connector.id })
                    .where(
                        and(
                            eq(grant.id, desktopGrantId),
                            eq(grant.knowledgeModelId, input.knowledgeModelId),
                            eq(grant.userId, input.createdBy),
                            eq(grant.installationId, input.installationId),
                            isNull(grant.connectorId),
                            sql`${grant.pickerExpiresAt} > now()`,
                        ),
                    )
                    .returning({ id: grant.id });
                if (!linked) throw new Error('GitHub authorization expired or already used. Connect GitHub again.');
            }
            await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id });
            return connector;
        });
    }

    async editGitHubSelection(input: { requestedBy?: string; connectorId: string; organizationId: string; knowledgeModelId: string; revision: number; syncSelection: SyncRule[] }) {
        return this.db.transaction(async tx => {
            const [row] = await tx
                .update(knowledgeConnectors)
                .set({ syncSelection: input.syncSelection, configRevision: input.revision + 1, status: 'pending', lastError: null, lastCommitSha: null })
                .where(
                    and(
                        eq(knowledgeConnectors.id, input.connectorId),
                        eq(knowledgeConnectors.organizationId, input.organizationId),
                        eq(knowledgeConnectors.knowledgeModelId, input.knowledgeModelId),
                        eq(knowledgeConnectors.provider, 'github'),
                        ne(knowledgeConnectors.status, 'disabled'),
                        eq(knowledgeConnectors.configRevision, input.revision),
                    ),
                )
                .returning({ id: knowledgeConnectors.id });
            if (!row) throw new Error('Connector selection changed or is unavailable. Reopen the picker.');
            await tx
                .update(knowledgeConnectorSyncJobs)
                .set({ status: 'failed', leaseToken: null, error: 'Selection changed.' })
                .where(and(eq(knowledgeConnectorSyncJobs.connectorId, row.id), inArray(knowledgeConnectorSyncJobs.status, ['queued', 'running'])));
            await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: row.id, requestedBy: input.requestedBy });
            return row;
        });
    }

    async deleteConnector(input: { organizationId: string; connectorId: string }) {
        const connector = await this.getConnector(input);
        await this.db.transaction(async tx => {
            const [locked] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, connector.id)).for('update');
            if (!locked) return;
            await tx.select({ id: knowledgeModels.id }).from(knowledgeModels).where(eq(knowledgeModels.id, connector.knowledgeModelId)).for('update');
            const items = await tx
                .select({ sourceId: knowledgeConnectorItems.knowledgeSourceId })
                .from(knowledgeConnectorItems)
                .where(eq(knowledgeConnectorItems.connectorId, connector.id));
            await tx.delete(knowledgeConnectors).where(eq(knowledgeConnectors.id, connector.id));
            if (items.length)
                await tx.delete(knowledgeSources).where(
                    inArray(
                        knowledgeSources.id,
                        items.map(item => item.sourceId),
                    ),
                );
        });
        await this.touchModel(connector.knowledgeModelId);
    }

    async createLinearConnector(input: { organizationId: string; knowledgeModelId: string; credentialId: string; projectIds: string[]; createdBy: string }) {
        await this.getModel(input);
        return this.db.transaction(async tx => {
            const [credential] = await tx
                .select()
                .from(knowledgeLinearCredentials)
                .where(and(eq(knowledgeLinearCredentials.id, input.credentialId), eq(knowledgeLinearCredentials.organizationId, input.organizationId)))
                .for('update');
            if (!credential || credential.status !== 'active') throw new Error('Update the Linear API Key before syncing.');
            const [connector] = await tx
                .insert(knowledgeConnectors)
                .values({
                    ...input,
                    provider: 'linear',
                    linearWorkspaceId: credential.workspaceId,
                    linearWorkspaceName: credential.workspaceName,
                    projectIds: [...new Set(input.projectIds)],
                    nextSyncAt: new Date(),
                })
                .onConflictDoNothing({ target: [knowledgeConnectors.knowledgeModelId, knowledgeConnectors.provider, knowledgeConnectors.linearWorkspaceId] })
                .returning();
            if (!connector) throw new Error('A Linear connector already exists for this workspace. Edit its project selection instead.');
            await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id });
            return connector;
        });
    }

    async updateLinearProjects(input: { requestedBy?: string; organizationId: string; connectorId: string; projectIds: string[] }) {
        return this.db.transaction(async tx => {
            const [connector] = await tx
                .select()
                .from(knowledgeConnectors)
                .where(and(eq(knowledgeConnectors.id, input.connectorId), eq(knowledgeConnectors.organizationId, input.organizationId)))
                .for('update');
            if (!connector || connector.provider !== 'linear') throw new Error('Linear connector not found.');
            const [updated] = await tx
                .update(knowledgeConnectors)
                .set({
                    projectIds: [...new Set(input.projectIds)],
                    nextSyncAt: new Date(),
                    configRevision: connector.configRevision + 1,
                    status: connector.status === 'disabled' ? 'disabled' : 'pending',
                })
                .where(eq(knowledgeConnectors.id, connector.id))
                .returning();
            await tx
                .update(knowledgeConnectorSyncJobs)
                .set({ status: 'failed', leaseToken: null, error: 'Project selection changed.' })
                .where(and(eq(knowledgeConnectorSyncJobs.connectorId, connector.id), inArray(knowledgeConnectorSyncJobs.status, ['running', 'queued'])));
            if (updated.status !== 'disabled') await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id, requestedBy: input.requestedBy });
            return updated;
        });
    }

    async queueConnectorSync(input: { connectorId: string; requestedBy?: string; targetSha?: string | null }) {
        return this.db.transaction(async tx => {
            const [connector] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, input.connectorId)).for('update');
            if (!connector || connector.status === 'disabled') throw new Error('Knowledge connector is unavailable.');
            const [existing] = await tx
                .select()
                .from(knowledgeConnectorSyncJobs)
                .where(and(eq(knowledgeConnectorSyncJobs.connectorId, input.connectorId), eq(knowledgeConnectorSyncJobs.status, 'queued')))
                .limit(1);
            if (existing) {
                if (input.targetSha) await tx.update(knowledgeConnectorSyncJobs).set({ targetSha: input.targetSha }).where(eq(knowledgeConnectorSyncJobs.id, existing.id));
                return existing;
            }
            const [job] = await tx
                .insert(knowledgeConnectorSyncJobs)
                .values({ connectorId: input.connectorId, requestedBy: input.requestedBy, targetSha: input.targetSha ?? null })
                .returning();
            return job;
        });
    }

    async nextMaintenanceAt(providers: ('linear' | 'drive' | 'notion')[]) {
        const jobs = knowledgeConnectorSyncJobs;
        const tasks = knowledgeDocumentGenerationTasks;
        const [[sync], [queued], [running], [documents]] = await Promise.all([
            this.db
                .select({ at: min(knowledgeConnectors.nextSyncAt) })
                .from(knowledgeConnectors)
                .where(and(inArray(knowledgeConnectors.provider, providers), ne(knowledgeConnectors.status, 'disabled'))),
            this.db
                .select({ at: min(jobs.availableAt) })
                .from(jobs)
                .innerJoin(knowledgeConnectors, eq(jobs.connectorId, knowledgeConnectors.id))
                .where(and(eq(jobs.status, 'queued'), notInArray(knowledgeConnectors.status, ['disabled', 'syncing']))),
            this.db
                .select({ at: min(jobs.updatedAt) })
                .from(jobs)
                .where(eq(jobs.status, 'running')),
            this.db
                .select({ at: min(tasks.leaseExpiresAt), queued: sql<boolean>`bool_or(${tasks.status} = 'queued')` })
                .from(tasks)
                .where(inArray(tasks.status, ['queued', 'running'])),
        ]);
        if (documents.queued) return Date.now();
        const times = [sync.at?.getTime(), queued.at?.getTime(), running.at ? running.at.getTime() + 5 * 60_000 + 1 : null, documents.at?.getTime()].filter(
            (time): time is number => time != null,
        );
        return times.length ? Math.min(...times) : null;
    }

    async recoverConnectorSyncJobs() {
        const staleBefore = new Date(Date.now() - 5 * 60_000);
        const stale = await this.db
            .select({ connectorId: knowledgeConnectorSyncJobs.connectorId })
            .from(knowledgeConnectorSyncJobs)
            .where(and(eq(knowledgeConnectorSyncJobs.status, 'running'), lt(knowledgeConnectorSyncJobs.updatedAt, staleBefore)));
        for (const connectorId of new Set(stale.map(job => job.connectorId)))
            await this.db.transaction(async tx => {
                const [connector] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, connectorId)).for('update');
                if (!connector) return;
                const recovered = await tx
                    .update(knowledgeConnectorSyncJobs)
                    .set({ status: connector.status === 'disabled' ? 'failed' : 'queued', leaseToken: null, availableAt: new Date() })
                    .where(
                        and(
                            eq(knowledgeConnectorSyncJobs.connectorId, connectorId),
                            eq(knowledgeConnectorSyncJobs.status, 'running'),
                            lt(knowledgeConnectorSyncJobs.updatedAt, staleBefore),
                        ),
                    )
                    .returning();
                const [active] = await tx
                    .select({ id: knowledgeConnectorSyncJobs.id })
                    .from(knowledgeConnectorSyncJobs)
                    .where(and(eq(knowledgeConnectorSyncJobs.connectorId, connectorId), eq(knowledgeConnectorSyncJobs.status, 'running')))
                    .limit(1);
                if (recovered.length && !active && connector.status === 'syncing')
                    await tx.update(knowledgeConnectors).set({ status: 'pending' }).where(eq(knowledgeConnectors.id, connectorId));
            });
    }

    async queueDueConnectors(provider: 'linear' | 'drive' | 'notion') {
        const due = await this.db
            .select({ id: knowledgeConnectors.id })
            .from(knowledgeConnectors)
            .where(and(eq(knowledgeConnectors.provider, provider), ne(knowledgeConnectors.status, 'disabled'), lte(knowledgeConnectors.nextSyncAt, new Date())));
        for (const connector of due)
            await this.db.transaction(async tx => {
                const [claimed] = await tx
                    .select()
                    .from(knowledgeConnectors)
                    .where(and(eq(knowledgeConnectors.id, connector.id), lte(knowledgeConnectors.nextSyncAt, new Date()), ne(knowledgeConnectors.status, 'disabled')))
                    .for('update');
                if (!claimed) return;
                const [existing] = await tx
                    .select({ id: knowledgeConnectorSyncJobs.id })
                    .from(knowledgeConnectorSyncJobs)
                    .where(and(eq(knowledgeConnectorSyncJobs.connectorId, connector.id), eq(knowledgeConnectorSyncJobs.status, 'queued')))
                    .limit(1);
                if (!existing) await tx.insert(knowledgeConnectorSyncJobs).values({ connectorId: connector.id });
                await tx
                    .update(knowledgeConnectors)
                    .set({ nextSyncAt: new Date(Date.now() + LINEAR_SYNC_INTERVAL_MS) })
                    .where(eq(knowledgeConnectors.id, connector.id));
            });
    }

    async claimConnectorSyncJob() {
        // Scan candidates so a busy connector cannot block unrelated work.
        const candidates = await this.db
            .select({ job: knowledgeConnectorSyncJobs })
            .from(knowledgeConnectorSyncJobs)
            .innerJoin(knowledgeConnectors, eq(knowledgeConnectors.id, knowledgeConnectorSyncJobs.connectorId))
            .where(
                and(
                    eq(knowledgeConnectorSyncJobs.status, 'queued'),
                    lte(knowledgeConnectorSyncJobs.availableAt, new Date()),
                    ne(knowledgeConnectors.status, 'disabled'),
                    ne(knowledgeConnectors.status, 'syncing'),
                ),
            )
            .orderBy(asc(knowledgeConnectorSyncJobs.createdAt))
            .limit(20);
        for (const { job } of candidates) {
            const claimed = await this.db.transaction(async tx => {
                const [connector] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, job.connectorId)).for('update');
                if (!connector || connector.status === 'disabled' || connector.status === 'syncing') return null;
                const [current] = await tx
                    .select()
                    .from(knowledgeConnectorSyncJobs)
                    .where(and(eq(knowledgeConnectorSyncJobs.id, job.id), eq(knowledgeConnectorSyncJobs.status, 'queued')));
                if (!current) return null;
                if (current.attempts >= 5) {
                    await tx
                        .update(knowledgeConnectorSyncJobs)
                        .set({ status: 'failed', error: 'Synchronization exhausted five attempts.' })
                        .where(eq(knowledgeConnectorSyncJobs.id, job.id));
                    await tx
                        .update(knowledgeConnectors)
                        .set({ status: 'error', lastError: 'Synchronization exhausted five attempts.' })
                        .where(eq(knowledgeConnectors.id, connector.id));
                    return null;
                }
                const [result] = await tx
                    .update(knowledgeConnectorSyncJobs)
                    .set({ status: 'running', attempts: current.attempts + 1, leaseToken: newEntityId(), updatedAt: new Date() })
                    .where(eq(knowledgeConnectorSyncJobs.id, job.id))
                    .returning();
                await tx.update(knowledgeConnectors).set({ status: 'syncing', lastError: null, updatedAt: new Date() }).where(eq(knowledgeConnectors.id, connector.id));
                return { ...result, configRevision: connector.configRevision };
            });
            if (claimed) return claimed;
        }
        return null;
    }

    async heartbeatConnectorSyncJob(jobId: string, connectorId: string, leaseToken: string) {
        await this.db.transaction(async tx => {
            // The connector lock fences recovery against a heartbeat.
            await tx.select({ id: knowledgeConnectors.id }).from(knowledgeConnectors).where(eq(knowledgeConnectors.id, connectorId)).for('update');
            const [job] = await tx
                .update(knowledgeConnectorSyncJobs)
                .set({ updatedAt: new Date() })
                .where(and(eq(knowledgeConnectorSyncJobs.id, jobId), eq(knowledgeConnectorSyncJobs.leaseToken, leaseToken), eq(knowledgeConnectorSyncJobs.status, 'running')))
                .returning();
            if (job) await tx.update(knowledgeConnectors).set({ updatedAt: new Date() }).where(eq(knowledgeConnectors.id, connectorId));
        });
    }

    async finishConnectorSyncJob(input: { jobId: string; connectorId: string; leaseToken?: string; error?: string | null; retryAt?: Date; authorizationRevoked?: boolean }) {
        await this.db.transaction(async tx => {
            const [connector] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, input.connectorId)).for('update');
            if (!connector) return;
            if (input.retryAt) {
                const [owned] = await tx
                    .select({ id: knowledgeConnectorSyncJobs.id })
                    .from(knowledgeConnectorSyncJobs)
                    .where(
                        and(
                            eq(knowledgeConnectorSyncJobs.id, input.jobId),
                            eq(knowledgeConnectorSyncJobs.status, 'running'),
                            input.leaseToken ? eq(knowledgeConnectorSyncJobs.leaseToken, input.leaseToken) : undefined,
                        ),
                    );
                if (!owned) return;
                await tx
                    .update(knowledgeConnectorSyncJobs)
                    .set({ status: 'failed', error: 'Coalesced into the pending retry.' })
                    .where(and(eq(knowledgeConnectorSyncJobs.connectorId, connector.id), eq(knowledgeConnectorSyncJobs.status, 'queued')));
            }
            const [job] = await tx
                .update(knowledgeConnectorSyncJobs)
                .set({
                    status: input.retryAt ? 'queued' : input.error ? 'failed' : 'completed',
                    error: input.error ?? null,
                    availableAt: input.retryAt ?? new Date(),
                    leaseToken: null,
                    updatedAt: new Date(),
                })
                .where(
                    and(
                        eq(knowledgeConnectorSyncJobs.id, input.jobId),
                        eq(knowledgeConnectorSyncJobs.status, 'running'),
                        input.leaseToken ? eq(knowledgeConnectorSyncJobs.leaseToken, input.leaseToken) : undefined,
                    ),
                )
                .returning();
            if (job && input.error && connector.status !== 'disabled')
                await tx
                    .update(knowledgeConnectors)
                    .set({ status: input.authorizationRevoked ? 'disabled' : input.retryAt ? 'pending' : 'error', lastError: input.error.slice(0, 2000) })
                    .where(eq(knowledgeConnectors.id, connector.id));
        });
    }

    async applyConnectorSnapshot(
        input: KnowledgeConnectorSnapshot & {
            connectorId: string;
            configRevision?: number;
            jobId?: string;
            leaseToken?: string;
            localSelection?: SyncRule[];
            newLocal?: { organizationId: string; knowledgeModelId: string; displayName: string; createdBy: string };
        },
    ) {
        const validated = input.files.map(file => ({
            ...file,
            value: validateKnowledgeSource(
                file.format ? `source.${file.format === 'markdown' ? 'md' : file.format === 'text' ? 'txt' : 'yaml'}` : (file.path.split('/').pop() ?? file.path),
                file.contentText,
            ),
        }));
        if (new Set(input.files.map(file => file.path)).size !== input.files.length) throw new Error('Duplicate remote knowledge item.');
        await this.db.transaction(async tx => {
            if (input.newLocal) await tx.insert(knowledgeConnectors).values({ ...input.newLocal, id: input.connectorId, provider: 'local' });
            const [connector] = await tx.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, input.connectorId)).for('update');
            if (!connector || connector.status === 'disabled') throw new Error('Knowledge connector is unavailable.');
            await tx.select({ id: knowledgeModels.id }).from(knowledgeModels).where(eq(knowledgeModels.id, connector.knowledgeModelId)).for('update');
            if (input.configRevision !== undefined && connector.configRevision !== input.configRevision) throw new Error('Connector selection changed during synchronization.');
            if (input.jobId && input.leaseToken) {
                const [job] = await tx
                    .select()
                    .from(knowledgeConnectorSyncJobs)
                    .where(
                        and(
                            eq(knowledgeConnectorSyncJobs.id, input.jobId),
                            eq(knowledgeConnectorSyncJobs.leaseToken, input.leaseToken),
                            eq(knowledgeConnectorSyncJobs.status, 'running'),
                        ),
                    );
                if (!job) throw new Error('Synchronization lease expired.');
            }
            const existing = await tx.select().from(knowledgeConnectorItems).where(eq(knowledgeConnectorItems.connectorId, connector.id));
            const byPath = new Map(existing.map(item => [item.remotePath, item]));
            for (const file of validated) {
                const baseName = file.title ?? `${connector.repositoryFullName} · ${file.path.replaceAll('/', ' › ')}`;
                const suffix = ` · ${connector.id.slice(-8)} · ${file.path.split('/').pop()}`;
                const fileName =
                    connector.provider === 'drive' || connector.provider === 'notion' || connector.provider === 'local'
                        ? `managed · ${connector.id} · ${createHash('sha256').update(file.path).digest('hex')}`
                        : file.title
                          ? `${baseName.slice(0, Math.max(20, 240 - suffix.length))}${suffix}`
                          : `${baseName.slice(0, 240 - ` · ${connector.id.slice(-8)}`.length)} · ${connector.id.slice(-8)}`;
                const item = byPath.get(file.path);
                if (item) {
                    if (item.remoteSha !== file.sha) {
                        await tx
                            .update(knowledgeSources)
                            .set({ contentText: file.value.contentText, byteSize: file.value.byteSize, format: file.value.format, fileName })
                            .where(eq(knowledgeSources.id, item.knowledgeSourceId));
                    }
                    if (
                        item.remoteSha !== file.sha ||
                        item.sourceUrl !== (file.sourceUrl ?? null) ||
                        item.remoteTitle !== (file.title ?? null) ||
                        JSON.stringify(item.folderTrail) !== JSON.stringify(file.folderTrail ?? null) ||
                        item.projectId !== (file.projectId ?? null) ||
                        item.projectName !== (file.projectName ?? null)
                    )
                        await tx
                            .update(knowledgeConnectorItems)
                            .set({
                                remoteTitle: file.title ?? null,
                                folderTrail: file.folderTrail ?? null,
                                projectId: file.projectId ?? null,
                                projectName: file.projectName ?? null,
                                remoteSha: file.sha,
                                sourceUrl: file.sourceUrl ?? null,
                                updatedAt: new Date(),
                            })
                            .where(and(eq(knowledgeConnectorItems.connectorId, connector.id), eq(knowledgeConnectorItems.remotePath, file.path)));
                    byPath.delete(file.path);
                    continue;
                }
                const [source] = await tx
                    .insert(knowledgeSources)
                    .values({
                        organizationId: connector.organizationId,
                        knowledgeModelId: connector.knowledgeModelId,
                        fileName,
                        format: file.value.format,
                        contentText: file.value.contentText,
                        byteSize: file.value.byteSize,
                        createdBy: connector.createdBy,
                    })
                    .returning();
                await tx.insert(knowledgeConnectorItems).values({
                    connectorId: connector.id,
                    knowledgeSourceId: source.id,
                    remotePath: file.path,
                    remoteTitle: file.title ?? null,
                    folderTrail: file.folderTrail ?? null,
                    projectId: file.projectId ?? null,
                    projectName: file.projectName ?? null,
                    remoteSha: file.sha,
                    sourceUrl: file.sourceUrl ?? null,
                });
            }
            const removed = [...byPath.values()].map(item => item.knowledgeSourceId);
            if (removed.length) await tx.delete(knowledgeSources).where(inArray(knowledgeSources.id, removed));
            await tx
                .update(knowledgeConnectors)
                .set({
                    status: 'ready',
                    ...(input.folders ? { syncedFolders: input.folders } : {}),
                    ...(input.rootName ? { displayName: input.rootName } : {}),
                    lastCommitSha: input.commitSha ?? null,
                    ...(connector.provider === 'local' ? { configRevision: connector.configRevision + 1, syncSelection: input.localSelection } : {}),
                    ...(connector.provider === 'linear' || connector.provider === 'drive' || connector.provider === 'notion'
                        ? { nextSyncAt: new Date(Date.now() + LINEAR_SYNC_INTERVAL_MS) }
                        : {}),
                    lastSyncedAt: new Date(),
                    lastError: null,
                    updatedAt: new Date(),
                })
                .where(eq(knowledgeConnectors.id, connector.id));
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, connector.knowledgeModelId));
        });
    }

    async findConnectorsByGitHubRepository(input: { installationId: string; repositoryId?: string }) {
        const conditions = [eq(knowledgeConnectors.installationId, input.installationId), eq(knowledgeConnectors.provider, 'github' as const)];
        if (input.repositoryId) conditions.push(eq(knowledgeConnectors.repositoryId, input.repositoryId));
        return this.db
            .select()
            .from(knowledgeConnectors)
            .where(and(...conditions));
    }

    async disableConnectors(input: { installationId: string; repositoryIds?: string[] }) {
        const conditions = [eq(knowledgeConnectors.provider, 'github'), eq(knowledgeConnectors.installationId, input.installationId)];
        if (input.repositoryIds?.length) conditions.push(inArray(knowledgeConnectors.repositoryId, input.repositoryIds));
        await this.db
            .update(knowledgeConnectors)
            .set({ status: 'disabled', lastError: 'GitHub App access was removed.' })
            .where(and(...conditions));
    }

    async listVerifiedQueries(input: { organizationId: string; knowledgeModelId: string; query?: string | null; connectionId?: string | null }) {
        await this.getModel(input);
        const conditions = [eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId)];
        if (input.connectionId) conditions.push(eq(knowledgeVerifiedQueries.sourceConnectionId, input.connectionId));
        const terms = knowledgeSearchTokens(input.query ?? '');
        if (terms.length) {
            const patterns = terms.map(term => sql`${'%' + term.replace(/[\\%_]/g, '\\$&') + '%'}`);
            const text = sql`concat_ws(' ', ${knowledgeVerifiedQueries.title}, ${knowledgeVerifiedQueries.question}, ${knowledgeVerifiedQueries.description}, ${knowledgeVerifiedQueries.sql})`;
            conditions.push(sql`${text} ilike any(array[${sql.join(patterns, sql`, `)}]::text[])`);
        }
        return this.db
            .select({ ...getViewSelectedFields(knowledgeVerifiedQueries), updatedByName: user.name })
            .from(knowledgeVerifiedQueries)
            .leftJoin(user, eq(user.id, sql`COALESCE(${knowledgeVerifiedQueries.updatedBy}, ${knowledgeVerifiedQueries.createdBy})`))
            .where(and(...conditions))
            .orderBy(desc(knowledgeVerifiedQueries.updatedAt));
    }

    async createVerifiedQuery(input: {
        organizationId: string;
        context?: SnapshotQueryContext;
        knowledgeModelId: string;
        sourceConnectionId: string;
        title: string;
        question: string;
        sql: string;
        description?: string | null;
        knowledgeSourceIds?: string[];
        sourceType?: string | null;
        sourceId?: string | null;
        createdBy?: string | null;
    }) {
        return this.saveQuery({ ...input, userId: input.createdBy ?? null });
    }

    async updateSharedBody(input: {
        organizationId: string;
        context?: SnapshotQueryContext;
        knowledgeModelId: string;
        id: string;
        revision: number;
        title: string;
        sqlText: string;
        description?: string | null;
        userId: string;
    }) {
        return this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const [membership] = await tx
                .select()
                .from(knowledgeQueryMemberships)
                .where(and(eq(knowledgeQueryMemberships.knowledgeModelId, input.knowledgeModelId), eq(knowledgeQueryMemberships.id, input.id)));
            if (!membership) throw new Error('Verified query not found.');
            const pins = input.context && snapshotContext(membership.sourceConnectionId, input.context);
            const row = await updateQueryBody(tx, { ...input, id: membership.savedQueryId, snapshotContext: pins });
            await tx
                .update(knowledgeQueryMemberships)
                .set({ updatedBy: input.userId })
                .where(and(eq(knowledgeQueryMemberships.knowledgeModelId, input.knowledgeModelId), eq(knowledgeQueryMemberships.id, input.id)));
            return { id: row.id, revision: row.revision };
        });
    }

    async queryOptions(input: { organizationId: string; connectionId: string; userId: string }) {
        return this.db
            .select({ id: savedQueries.id, title: savedQueries.title })
            .from(savedQueries)
            .where(
                and(
                    eq(savedQueries.organizationId, input.organizationId),
                    eq(savedQueries.connectionId, input.connectionId),
                    or(
                        exists(
                            this.db
                                .select({ id: savedQueryCollections.queryId })
                                .from(savedQueryCollections)
                                .where(
                                    and(
                                        eq(savedQueryCollections.queryId, savedQueries.id),
                                        eq(savedQueryCollections.userId, input.userId),
                                        isNull(savedQueryCollections.archivedAt),
                                    ),
                                ),
                        ),
                        exists(
                            this.db.select({ id: knowledgeQueryMemberships.id }).from(knowledgeQueryMemberships).where(eq(knowledgeQueryMemberships.savedQueryId, savedQueries.id)),
                        ),
                    ),
                ),
            )
            .orderBy(asc(savedQueries.title), asc(savedQueries.id));
    }

    private async editableSavedQuery(db: QueryDatabase, input: { organizationId: string; connectionId: string; userId: string; id: string }) {
        const [query] = await db
            .select({
                id: savedQueries.id,
                collected: sql<boolean>`exists (${db
                    .select({ id: savedQueryCollections.queryId })
                    .from(savedQueryCollections)
                    .where(
                        and(eq(savedQueryCollections.queryId, savedQueries.id), eq(savedQueryCollections.userId, input.userId), isNull(savedQueryCollections.archivedAt)),
                    )})`.mapWith(Boolean),
                shared: sql<boolean>`exists (${db
                    .select({ id: knowledgeQueryMemberships.id })
                    .from(knowledgeQueryMemberships)
                    .where(eq(knowledgeQueryMemberships.savedQueryId, savedQueries.id))})`.mapWith(Boolean),
            })
            .from(savedQueries)
            .where(and(eq(savedQueries.id, input.id), eq(savedQueries.organizationId, input.organizationId), eq(savedQueries.connectionId, input.connectionId)))
            .limit(1);
        if (!query || (!query.collected && !query.shared)) throw new DatabaseError('Saved query unavailable.', 404);
        return query;
    }

    async listQueryMembershipOptions(input: { organizationId: string; connectionId: string; userId: string; id: string }) {
        const query = await this.editableSavedQuery(this.db, input);
        const models = await this.db
            .select({ id: knowledgeModels.id, name: knowledgeModels.name, membershipId: knowledgeQueryMemberships.id })
            .from(knowledgeModels)
            .leftJoin(knowledgeModelSources, and(eq(knowledgeModelSources.knowledgeModelId, knowledgeModels.id), eq(knowledgeModelSources.connectionId, input.connectionId)))
            .leftJoin(knowledgeQueryMemberships, and(eq(knowledgeQueryMemberships.knowledgeModelId, knowledgeModels.id), eq(knowledgeQueryMemberships.savedQueryId, input.id)))
            .where(and(eq(knowledgeModels.organizationId, input.organizationId), or(isNotNull(knowledgeModelSources.connectionId), isNotNull(knowledgeQueryMemberships.id))))
            .orderBy(desc(isNotNull(knowledgeQueryMemberships.id)), asc(knowledgeModels.name), asc(knowledgeModels.id));
        return { collected: query.collected, models: models.map(({ id, name, membershipId }) => ({ id, name, included: membershipId !== null })) };
    }

    async editSavedQuery(input: {
        organizationId: string;
        context?: SnapshotQueryContext;
        connectionId: string;
        userId: string;
        id: string;
        revision: number;
        title: string;
        sqlText: string;
        description: string | null;
        addModelIds: string[];
        removeModelIds: string[];
        newModelName?: string;
    }) {
        const added = [...new Set(input.addModelIds)];
        const removed = [...new Set(input.removeModelIds)];
        if (added.some(id => removed.includes(id))) throw new DatabaseError('A knowledge base cannot be both added and removed.', 400);
        return this.db.transaction(async tx => {
            if (input.newModelName) await lockQuerySource(tx, input.organizationId, input.connectionId, true);
            // Other knowledge writes lock the knowledge base before the shared query.
            const changed = [...added, ...removed].sort();
            for (const knowledgeModelId of changed) {
                await lockDirectory(tx, { organizationId: input.organizationId, knowledgeModelId });
            }
            if (added.length) {
                const linked = await tx
                    .select({ id: knowledgeModelSources.knowledgeModelId })
                    .from(knowledgeModelSources)
                    .where(and(inArray(knowledgeModelSources.knowledgeModelId, added), eq(knowledgeModelSources.connectionId, input.connectionId)))
                    .for('share');
                if (linked.length !== added.length) throw new DatabaseError('This data source is not linked to a selected knowledge base.', 400);
            }
            if (input.newModelName) {
                const modelId = await this.insertModel(tx, { organizationId: input.organizationId, name: input.newModelName }, [input.connectionId]);
                added.push(modelId);
                changed.push(modelId);
            }
            const [locked] = await tx
                .select({ id: savedQueries.id })
                .from(savedQueries)
                .where(and(eq(savedQueries.id, input.id), eq(savedQueries.organizationId, input.organizationId), eq(savedQueries.connectionId, input.connectionId)))
                .for('update');
            if (!locked) throw new DatabaseError('Saved query unavailable.', 404);
            const query = await this.editableSavedQuery(tx, input);
            const row = await updateQueryBody(tx, { ...input, snapshotContext: input.context && snapshotContext(input.connectionId, input.context) });
            if (added.length) {
                await tx
                    .insert(knowledgeQueryMemberships)
                    .values(
                        added.map(knowledgeModelId => ({
                            id: row.id,
                            savedQueryId: row.id,
                            knowledgeModelId,
                            sourceConnectionId: input.connectionId,
                            question: '',
                            sourceType: 'workspace',
                            createdBy: input.userId,
                            updatedBy: input.userId,
                        })),
                    )
                    .onConflictDoNothing({ target: [knowledgeQueryMemberships.knowledgeModelId, knowledgeQueryMemberships.savedQueryId] });
            }
            if (removed.length) {
                if (!query.collected) {
                    const [remaining] = await tx
                        .select({ id: knowledgeQueryMemberships.id })
                        .from(knowledgeQueryMemberships)
                        .where(and(eq(knowledgeQueryMemberships.savedQueryId, row.id), notInArray(knowledgeQueryMemberships.knowledgeModelId, removed)))
                        .limit(1);
                    if (!remaining) {
                        const personal = new PostgresSavedQueriesRepository();
                        await personal.init(tx);
                        await personal.collectShared(input);
                    }
                }
                await tx
                    .delete(knowledgeQueryMemberships)
                    .where(and(eq(knowledgeQueryMemberships.savedQueryId, row.id), inArray(knowledgeQueryMemberships.knowledgeModelId, removed)));
            }
            if (changed.length) await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(inArray(knowledgeModels.id, changed));
            return { id: row.id, revision: row.revision };
        });
    }

    async listConnectionQueries(input: { organizationId: string; connectionId: string }) {
        return this.db
            .selectDistinctOn([savedQueries.id], {
                id: savedQueries.id,
                title: savedQueries.title,
                sqlText: savedQueries.sqlText,
                context: savedQueries.snapshotContext,
                description: savedQueries.description,
                revision: savedQueries.revision,
                knowledgeModelId: knowledgeQueryMemberships.knowledgeModelId,
                queryId: knowledgeQueryMemberships.id,
            })
            .from(savedQueries)
            .innerJoin(knowledgeQueryMemberships, eq(knowledgeQueryMemberships.savedQueryId, savedQueries.id))
            .where(and(eq(savedQueries.organizationId, input.organizationId), eq(savedQueries.connectionId, input.connectionId)))
            .orderBy(savedQueries.id, knowledgeQueryMemberships.knowledgeModelId);
    }

    async saveQuery(input: {
        organizationId: string;
        context?: SnapshotQueryContext;
        userId: string | null;
        sourceConnectionId: string;
        knowledgeModelId?: string;
        knowledgeModelIds?: string[];
        newModelName?: string;
        existingQueryId?: string;
        requestId?: string;
        title?: string;
        sql?: string;
        description?: string | null;
        question?: string;
        edit?: { revision: number; title: string; sqlText: string; description: string | null };
        sourceType?: string | null;
        sourceId?: string | null;
        knowledgeSourceIds?: string[];
        collect?: boolean;
        folderId?: string | null;
    }) {
        const selectedModelIds = [...new Set(input.knowledgeModelIds ?? (input.knowledgeModelId ? [input.knowledgeModelId] : []))].sort();
        const newModelName = input.newModelName?.trim();
        if ((input.knowledgeModelId && input.knowledgeModelIds) || Boolean(selectedModelIds.length) === Boolean(newModelName)) {
            throw new Error('Choose existing knowledge bases or enter a new name.');
        }
        if (selectedModelIds.length > 1 && (input.existingQueryId || input.knowledgeSourceIds?.length)) {
            throw new Error('Multiple knowledge bases can be selected when saving a new query without source documents.');
        }
        if (input.existingQueryId && (input.sql !== undefined || input.title !== undefined)) throw new Error('Edit shared SQL separately from adding it to a knowledge base.');
        if (input.edit && !input.existingQueryId) throw new Error('Select an existing query to edit.');
        const result = await this.db.transaction(async tx => {
            const { organizationId, userId, sourceConnectionId: connectionId } = input;
            const fingerprint = createHash('sha256')
                .update(
                    JSON.stringify(
                        Object.entries({ ...input, knowledgeModelIds: input.knowledgeModelIds ? selectedModelIds : undefined })
                            .filter(([, value]) => value !== undefined)
                            .sort(([a], [b]) => a.localeCompare(b)),
                    ),
                )
                .digest('hex');
            const request = input.requestId && userId ? { organizationId, userId, requestId: input.requestId } : null;
            if (request) {
                const [reserved] = await tx
                    .insert(querySaveRequests)
                    .values({ ...request, fingerprint })
                    .onConflictDoNothing()
                    .returning();
                if (!reserved) {
                    const [previous] = await tx
                        .select()
                        .from(querySaveRequests)
                        .where(
                            and(
                                eq(querySaveRequests.organizationId, organizationId),
                                eq(querySaveRequests.userId, request.userId),
                                eq(querySaveRequests.requestId, request.requestId),
                            ),
                        );
                    if (previous?.fingerprint !== fingerprint || !previous.queryId || !previous.knowledgeModelId)
                        throw new DatabaseError('Save request already used. Reopen the dialog to save a different query.', 409);
                    return { id: previous.queryId, knowledgeModelId: previous.knowledgeModelId };
                }
            }
            await lockQuerySource(tx, organizationId, connectionId);
            const modelIds = newModelName ? [await this.insertModel(tx, { organizationId, name: newModelName }, [connectionId])] : selectedModelIds;
            for (const knowledgeModelId of modelIds) {
                await lockDirectory(tx, { organizationId, knowledgeModelId });
            }
            const linked = await tx
                .select({ id: knowledgeModelSources.knowledgeModelId })
                .from(knowledgeModelSources)
                .where(and(inArray(knowledgeModelSources.knowledgeModelId, modelIds), eq(knowledgeModelSources.connectionId, connectionId)))
                .for('share');
            if (linked.length !== modelIds.length) throw new Error('This data source is not linked to a selected knowledge base.');
            const knowledgeModelId = modelIds[0]!;
            let id = input.existingQueryId;
            if (id) {
                const [query] = await tx
                    .select()
                    .from(savedQueries)
                    .where(and(eq(savedQueries.id, id), eq(savedQueries.organizationId, organizationId), eq(savedQueries.connectionId, connectionId)))
                    .for('update');
                const [personal] = userId
                    ? await tx
                          .select({ id: savedQueryCollections.queryId })
                          .from(savedQueryCollections)
                          .where(and(eq(savedQueryCollections.queryId, id), eq(savedQueryCollections.userId, userId), isNull(savedQueryCollections.archivedAt)))
                    : [];
                const [shared] = await tx
                    .select({ id: knowledgeQueryMemberships.id })
                    .from(knowledgeQueryMemberships)
                    .where(eq(knowledgeQueryMemberships.savedQueryId, id))
                    .limit(1);
                if (!query || (!personal && !shared)) throw new Error('Saved query unavailable.');
                if (input.edit) {
                    await updateQueryBody(tx, { ...input.edit, organizationId, id, snapshotContext: input.context && snapshotContext(connectionId, input.context) });
                } else if (query.namingSource === 'pending' || query.namingSource === 'rule')
                    await tx.update(savedQueries).set({ namingSource: 'manual', namingRequestId: null }).where(eq(savedQueries.id, id));
            } else {
                if (!input.sql?.trim() || !input.title?.trim()) throw new Error('Enter a title and SQL.');
                id = 'kvq_' + newEntityId();
                if (input.collect && userId) {
                    const repo = new PostgresSavedQueriesRepository();
                    await repo.init(tx);
                    await repo.create({
                        id,
                        organizationId,
                        userId,
                        connectionId,
                        title: input.title.trim(),
                        sqlText: input.sql.trim(),
                        context: input.context,
                        description: input.description,
                        folderId: input.folderId,
                    });
                } else {
                    await tx.insert(savedQueries).values({
                        id,
                        organizationId,
                        connectionId,
                        title: input.title.trim(),
                        sqlText: input.sql.trim(),
                        description: input.description?.trim() || null,
                        snapshotContext: snapshotContext(connectionId, input.context),
                    });
                }
            }
            const savedQueryId = id;
            const memberships = await tx
                .insert(knowledgeQueryMemberships)
                .values(
                    modelIds.map(modelId => ({
                        id: savedQueryId,
                        savedQueryId,
                        knowledgeModelId: modelId,
                        sourceConnectionId: connectionId,
                        question: input.question?.trim() ?? '',
                        sourceType: input.sourceType ?? 'manual',
                        sourceId: input.sourceId,
                        createdBy: userId,
                        updatedBy: userId,
                    })),
                )
                .onConflictDoNothing({ target: [knowledgeQueryMemberships.knowledgeModelId, knowledgeQueryMemberships.savedQueryId] })
                .returning();
            if (!memberships.length) {
                const [existing] = await tx
                    .select()
                    .from(knowledgeQueryMemberships)
                    .where(and(eq(knowledgeQueryMemberships.knowledgeModelId, knowledgeModelId), eq(knowledgeQueryMemberships.savedQueryId, id)));
                id = existing!.id;
            } else if (input.knowledgeSourceIds?.length) {
                await this.writeQuerySources(tx, { knowledgeModelId, queryId: id, sourceIds: input.knowledgeSourceIds, createdBy: userId });
            }
            if (input.existingQueryId && input.collect && userId) {
                const personal = new PostgresSavedQueriesRepository();
                await personal.init(tx);
                await personal.collectShared({ organizationId, userId, connectionId, id: input.existingQueryId, folderId: input.folderId });
            }
            if (request)
                await tx
                    .update(querySaveRequests)
                    .set({ queryId: id, knowledgeModelId })
                    .where(
                        and(eq(querySaveRequests.organizationId, organizationId), eq(querySaveRequests.userId, request.userId), eq(querySaveRequests.requestId, request.requestId)),
                    );
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(inArray(knowledgeModels.id, modelIds));
            return { id, knowledgeModelId };
        });
        return this.getVerifiedQuery({ organizationId: input.organizationId, ...result });
    }

    async updateVerifiedQuery(input: {
        revision?: number;
        organizationId: string;
        knowledgeModelId: string;
        id: string;
        title: string;
        question?: string;
        sql: string;
        description?: string | null;
        knowledgeSourceIds?: string[];
        updatedBy?: string | null;
    }) {
        await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const [membership] = await tx
                .select()
                .from(knowledgeQueryMemberships)
                .where(and(eq(knowledgeQueryMemberships.id, input.id), eq(knowledgeQueryMemberships.knowledgeModelId, input.knowledgeModelId)));
            if (!membership) throw new Error('Verified query not found.');
            const [asset] = await tx
                .select()
                .from(savedQueries)
                .where(and(eq(savedQueries.id, membership.savedQueryId), eq(savedQueries.organizationId, input.organizationId)))
                .for('update');
            if (!asset) throw new Error('Verified query not found.');
            if (input.revision !== undefined && input.revision !== asset.revision) throw new DatabaseError('Query changed. Reload before saving.', 409);
            const title = input.title.trim();
            const sqlText = input.sql.trim();
            const description = input.description === undefined ? asset.description : (input.description?.trim() ?? null);
            if (title !== asset.title || sqlText !== asset.sqlText || description !== asset.description) {
                await updateQueryBody(tx, { organizationId: input.organizationId, id: asset.id, title, sqlText, description, revision: asset.revision });
            }
            await tx
                .update(knowledgeQueryMemberships)
                .set({ question: input.question?.trim(), updatedBy: input.updatedBy })
                .where(and(eq(knowledgeQueryMemberships.id, input.id), eq(knowledgeQueryMemberships.knowledgeModelId, input.knowledgeModelId)));
            if (input.knowledgeSourceIds) await this.writeQuerySources(tx, { ...input, queryId: input.id, sourceIds: input.knowledgeSourceIds, createdBy: input.updatedBy });
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, input.knowledgeModelId));
        });
        return this.getVerifiedQuery(input);
    }

    async getVerifiedQuery(input: { organizationId: string; knowledgeModelId: string; id: string }) {
        await this.getModel(input);
        const [row] = await this.db
            .select({ ...getViewSelectedFields(knowledgeVerifiedQueries), updatedByName: user.name })
            .from(knowledgeVerifiedQueries)
            .leftJoin(user, eq(user.id, sql`COALESCE(${knowledgeVerifiedQueries.updatedBy}, ${knowledgeVerifiedQueries.createdBy})`))
            .where(and(eq(knowledgeVerifiedQueries.id, input.id), eq(knowledgeVerifiedQueries.knowledgeModelId, input.knowledgeModelId)))
            .limit(1);
        if (!row) throw new Error('Verified query not found.');
        return row;
    }

    async deleteVerifiedQuery(input: { organizationId: string; knowledgeModelId: string; id: string }) {
        await this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            await tx
                .delete(knowledgeQueryMemberships)
                .where(and(eq(knowledgeQueryMemberships.id, input.id), eq(knowledgeQueryMemberships.knowledgeModelId, input.knowledgeModelId)));
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, input.knowledgeModelId));
        });
    }
}
