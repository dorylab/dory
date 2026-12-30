import type { PluginResultSource } from '@dory/shared/types/plugin-result';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { getClient } from '@dory/database/postgres/client';
import { getResultSetRetentionDaysFromOrganizationMetadata } from '@dory/database/postgres/impl/organization';
import {
    artifacts,
    comparisons,
    connections,
    findingArtifacts,
    findings,
    organizations,
    resultSetExports,
    resultSets,
    user,
    workQuerySessions,
    works,
    type ArtifactChartState,
    type ArtifactType,
    type NewArtifact,
} from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import { canReadAttachmentSource, type ChatAttachmentSource } from '@dory/shared/types/chat-attachment';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import type { NamingMetadata } from '@dory/shared/utils/sql-name';
import { and, count, desc, eq, gt, ilike, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import { isReportArtifactReferenced, isReportResultSetReferenced, lockResultSet, reportArtifactReference } from '../work-documents/evidence-retention';

export type ArtifactSummary = NamingMetadata & {
    id: string;
    type: ArtifactType;
    title: string;
    status: string;
    resourceId: string;
    parentArtifactId: string | null;
    sourceResultSetId: string | null;
    connectionId: string | null;
    connectionName: string | null;
    workId: string | null;
    agentRunId: string | null;
    runTitle: string | null;
    comparisonId: string | null;
    comparisonName: string | null;
    sourceType: string | null;
    createdByActorType: string;
    createdByActorId: string | null;
    createdByName: string | null;
    rowCount: number | null;
    byteSize: number | null;
    fileName: string | null;
    fileFormat: 'csv' | 'parquet' | null;
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date | null;
    pinnedAt: Date | null;
    pinnedByActorId: string | null;
    retentionDays: number | null;
    usedByCount: number;
};

export type ArtifactWorkspaceTarget =
    | {
          mode: 'agent';
          workId: string;
          connectionId: string;
          tabId: string;
          sessionId: string;
          setIndex: number;
          sql: string | null;
      }
    | {
          mode: 'sql';
          workId: null;
          connectionId: string;
          tabId: string;
          sessionId: string;
          setIndex: number;
          sql: string | null;
      };

export type ArtifactDetail = ArtifactSummary & {
    chartState: ArtifactChartState | null;
    resultSet: {
        sourceDatabaseName: string | null;
        attachmentSource?: ChatAttachmentSource | null;
        pluginSource?: PluginResultSource | null;
        id: string;
        columns: unknown[];
        dataAvailability: string;
        status: string;
        limited: boolean;
        sql: string | null;
        previewRowCount: number;
    } | null;
    workspaceTarget: ArtifactWorkspaceTarget | null;
    downloadUrl: string | null;
    usedBy: Array<{ findingId: string; workId: string; title: string }>;
};

type ArtifactWorkspaceResultSet = Pick<typeof resultSets.$inferSelect, 'connectionId' | 'tabId' | 'sessionId' | 'setIndex' | 'sql' | 'workId'>;

function artifactScope(userId?: string, allowedIds?: string[] | null, chatId?: string | null) {
    if (!userId || isDesktopRuntime()) return undefined;
    const origins = sql`dory_artifact_origins(${artifacts.organizationId}, ${artifacts.id})`;
    return and(
        sql`dory_history_visible(${artifacts.organizationId}, ${userId}, ${origins})`,
        allowedIds
            ? or(
                  sql`cardinality(${origins}) > 0 AND NOT EXISTS (SELECT FROM unnest(${origins}) src WHERE NOT (${JSON.stringify(allowedIds)}::jsonb ? src))`,
                  // A bound chat can read its owner's private file without a database selection.
                  chatId ? sql`${resultSets.attachmentSource}->>'userId' = ${userId} AND ${resultSets.attachmentSource}->>'chatId' = ${chatId}` : undefined,
              )
            : undefined,
    );
}

function artifactSearch(query?: string | null) {
    const term = query?.trim();
    if (!term) return undefined;
    const match = `%${term.replace(/[%_]/g, value => `\\${value}`)}%`;
    return or(ilike(artifacts.title, match), ilike(connections.name, match), ilike(works.title, match), ilike(comparisons.name, match));
}

export function resolveArtifactWorkspaceTarget(input: {
    type: ArtifactType;
    comparisonId: string | null;
    artifactWorkId: string | null;
    resultSet: ArtifactWorkspaceResultSet | null;
}): ArtifactWorkspaceTarget | null {
    const { resultSet } = input;
    if (input.type === 'file' || input.comparisonId || !resultSet?.connectionId || !resultSet.tabId || !resultSet.sessionId || typeof resultSet.setIndex !== 'number') {
        return null;
    }

    const workId = input.artifactWorkId ?? resultSet.workId;
    const common = {
        connectionId: resultSet.connectionId,
        tabId: resultSet.tabId,
        sessionId: resultSet.sessionId,
        setIndex: resultSet.setIndex,
        sql: resultSet.sql,
    };
    return workId ? { ...common, mode: 'agent', workId } : { ...common, mode: 'sql', workId: null };
}

function defaultTitle(type: ArtifactType, resourceId: string) {
    const label = type === 'result_set' ? 'Result Set' : type === 'chart' ? 'Chart' : 'File';
    return `${label} ${resourceId.replace(/^[^_]+_/, '').slice(0, 8)}`;
}

export function formatSqlResultTitle(sql: string | null) {
    const normalized =
        sql
            ?.replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/--.*$/gm, ' ')
            .replace(/\s+/g, ' ')
            .trim() ?? '';
    const tableName = normalized
        .match(/\b(?:from|join|into|update|table)\s+["`]?([a-zA-Z0-9_.-]+)/i)?.[1]
        ?.split('.')
        .filter(Boolean)
        .pop();
    const subject = tableName
        ? tableName
              .split(/[_\s.-]+/)
              .filter(Boolean)
              .slice(0, 3)
              .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
              .join(' ')
        : 'Query';
    const projection = normalized.match(/\bselect\s+(.+?)\s+\bfrom\b/i)?.[1];
    const aliases = projection?.match(/\bas\s+["`]?([a-zA-Z0-9_.-]+)/gi)?.map(alias => alias.replace(/^\bas\s+/i, '').replace(/["`]/g, '')) ?? [];
    const detail = aliases.length ? aliases.join(', ') : projection;
    if (/\bselect\b/i.test(normalized) && detail) {
        const readableDetail = detail.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
        return `${subject} — ${readableDetail.slice(0, 72)}${readableDetail.length > 72 ? '…' : ''}`;
    }
    if (/^\s*select\b/i.test(normalized)) return `${subject} query`;
    return `${subject} result`;
}

function displayTitle(input: { artifact: typeof artifacts.$inferSelect; resultSetSql: string | null }) {
    return input.artifact.title;
}

export class PostgresArtifactsRepository {
    private db!: PostgresDBClient;

    async init(injectedClient?: PostgresDBClient) {
        const client = injectedClient ?? (await getClient());
        if (!client) throw new DatabaseError('Database connection failed', 500);
        this.db = client as PostgresDBClient;
    }

    async register(input: Omit<NewArtifact, 'id' | 'title'> & { id?: string; title?: string | null }) {
        this.assertInited();
        const id = input.id ?? `art_${newEntityId()}`;
        const title = input.title?.trim() || defaultTitle(input.type, input.resourceId);
        const [row] = await this.db
            .insert(artifacts)
            .values({ ...input, id, title })
            .onConflictDoUpdate({
                target: [artifacts.organizationId, artifacts.type, artifacts.resourceId],
                set: {
                    status: input.status ?? 'ready',
                    byteSize: input.byteSize ?? null,
                    expiresAt: input.expiresAt ?? null,
                    updatedAt: new Date(),
                },
            })
            .returning();
        return row;
    }

    async list(input: {
        organizationId: string;
        userId?: string;
        allowedIds?: string[] | null;
        query?: string | null;
        types?: ArtifactType[];
        pinnedOnly?: boolean;
        offset?: number;
        limit?: number;
    }) {
        this.assertInited();
        const conditions = [
            eq(artifacts.organizationId, input.organizationId),
            or(eq(artifacts.visibility, 'catalog'), isNotNull(resultSets.pinnedAt), reportArtifactReference(input.organizationId, artifacts.id))!,
            or(isNull(artifacts.expiresAt), gt(artifacts.expiresAt, new Date()), reportArtifactReference(input.organizationId, artifacts.id))!,
        ];
        conditions.push(or(isNull(resultSets.attachmentSource), input.userId ? eq(artifacts.createdByActorId, input.userId) : isNull(artifacts.id))!);
        if (input.userId) conditions.push(or(isNull(artifacts.workId), eq(works.userId, input.userId))!);
        if (input.types?.length) conditions.push(inArray(artifacts.type, input.types));
        if (input.pinnedOnly) conditions.push(isNotNull(resultSets.pinnedAt));
        const where = and(...conditions, artifactScope(input.userId, input.allowedIds), artifactSearch(input.query));
        const findingUsage = this.db
            .select({ artifactId: findingArtifacts.artifactId, usedByCount: count(findingArtifacts.findingId).as('used_by_count') })
            .from(findingArtifacts)
            .innerJoin(findings, eq(findings.id, findingArtifacts.findingId))
            .where(eq(findings.organizationId, input.organizationId))
            .groupBy(findingArtifacts.artifactId)
            .as('finding_usage');
        const base = this.db
            .select({
                artifact: artifacts,
                connectionName: connections.name,
                runTitle: works.title,
                comparisonName: comparisons.name,
                rowCount: resultSets.rowCount,
                resultSetSql: resultSets.sql,
                pinnedAt: resultSets.pinnedAt,
                pinnedByActorId: resultSets.pinnedByActorId,
                createdByName: user.name,
                usedByCount: findingUsage.usedByCount,
            })
            .from(artifacts)
            .leftJoin(connections, and(eq(connections.organizationId, artifacts.organizationId), eq(connections.id, artifacts.connectionId)))
            .leftJoin(works, eq(works.workId, artifacts.workId))
            .leftJoin(comparisons, and(eq(comparisons.organizationId, artifacts.organizationId), eq(comparisons.id, artifacts.comparisonId)))
            .leftJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
            .leftJoin(user, eq(user.id, artifacts.createdByActorId))
            .leftJoin(findingUsage, eq(findingUsage.artifactId, artifacts.id))
            .where(where);
        const [rows, totals] = await Promise.all([
            base
                .orderBy(desc(artifacts.createdAt), desc(artifacts.id))
                .limit(Math.min(input.limit ?? 50, 100))
                .offset(input.offset ?? 0),
            this.db
                .select({ total: count() })
                .from(artifacts)
                .leftJoin(connections, and(eq(connections.organizationId, artifacts.organizationId), eq(connections.id, artifacts.connectionId)))
                .leftJoin(works, eq(works.workId, artifacts.workId))
                .leftJoin(comparisons, and(eq(comparisons.organizationId, artifacts.organizationId), eq(comparisons.id, artifacts.comparisonId)))
                .leftJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
                .where(where),
        ]);
        return { rows: rows.map(row => this.toSummary(row)), total: Number(totals[0]?.total ?? 0) };
    }

    async listReportSources(input: { organizationId: string; userId: string; scope: AnalysisScope; chatId: string | null; query?: string; artifactId?: string }) {
        this.assertInited();
        const database = sql<string>`coalesce(${resultSets.sourceDatabaseName}, ${workQuerySessions.database})`;
        const connection = or(
            ...input.scope.connectionIds.map(id => {
                const databases = getAnalysisDatabases(input.scope, id);
                return and(eq(artifacts.connectionId, id), databases === undefined ? undefined : inArray(database, databases));
            }),
        );
        const attachment = input.chatId
            ? sql`${resultSets.attachmentSource}->>'chatId' = ${input.chatId} and ${resultSets.attachmentSource}->>'userId' = ${input.userId}`
            : undefined;
        const inScope = or(connection && and(isNull(resultSets.attachmentSource), connection), attachment);
        if (!inScope) return [];
        const results = await this.db
            .select({ artifact: artifacts, resultSetSql: resultSets.sql })
            .from(artifacts)
            .innerJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
            .leftJoin(workQuerySessions, and(eq(workQuerySessions.workId, resultSets.workId), eq(workQuerySessions.sessionId, resultSets.sessionId)))
            .leftJoin(connections, and(eq(connections.organizationId, artifacts.organizationId), eq(connections.id, artifacts.connectionId)))
            .leftJoin(works, eq(works.workId, artifacts.workId))
            .leftJoin(comparisons, and(eq(comparisons.organizationId, artifacts.organizationId), eq(comparisons.id, artifacts.comparisonId)))
            .where(
                and(
                    eq(artifacts.organizationId, input.organizationId),
                    eq(artifacts.type, 'result_set'),
                    eq(artifacts.status, 'ready'),
                    ne(resultSets.dataAvailability, 'none'),
                    or(isNull(artifacts.workId), and(eq(works.userId, input.userId), eq(works.organizationId, input.organizationId))),
                    or(eq(artifacts.visibility, 'catalog'), isNotNull(resultSets.pinnedAt), reportArtifactReference(input.organizationId, artifacts.id)),
                    or(
                        isNull(artifacts.expiresAt),
                        gt(artifacts.expiresAt, new Date()),
                        isNotNull(resultSets.pinnedAt),
                        reportArtifactReference(input.organizationId, artifacts.id),
                    ),
                    artifactScope(input.userId),
                    inScope,
                    artifactSearch(input.query),
                    input.artifactId ? eq(artifacts.id, input.artifactId) : undefined,
                ),
            )
            .orderBy(desc(artifacts.createdAt), desc(artifacts.id))
            .limit(100);
        return results.map(row => ({ id: row.artifact.id, title: displayTitle(row) }));
    }

    async listByWork(input: { userId?: string; organizationId: string; workId: string }) {
        this.assertInited();
        const rows = await this.db
            .select({
                artifact: artifacts,
                connectionName: connections.name,
                runTitle: works.title,
                comparisonName: comparisons.name,
                rowCount: resultSets.rowCount,
                resultSetSql: resultSets.sql,
                pinnedAt: resultSets.pinnedAt,
                pinnedByActorId: resultSets.pinnedByActorId,
                createdByName: user.name,
            })
            .from(artifacts)
            .leftJoin(connections, and(eq(connections.organizationId, artifacts.organizationId), eq(connections.id, artifacts.connectionId)))
            .leftJoin(works, eq(works.workId, artifacts.workId))
            .leftJoin(comparisons, and(eq(comparisons.organizationId, artifacts.organizationId), eq(comparisons.id, artifacts.comparisonId)))
            .leftJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
            .leftJoin(user, eq(user.id, artifacts.createdByActorId))
            .where(
                and(
                    eq(artifacts.organizationId, input.organizationId),
                    artifactScope(input.userId),
                    or(eq(artifacts.workId, input.workId), eq(artifacts.agentRunId, input.workId)),
                    or(isNull(resultSets.attachmentSource), input.userId ? eq(artifacts.createdByActorId, input.userId) : isNull(artifacts.id)),
                ),
            )
            .orderBy(desc(artifacts.createdAt));
        return rows.map(row => this.toSummary(row));
    }

    /** Preserve the distinction between a revoked artifact and one removed by result retention. Never read rows. */
    async handoffAvailability(input: { organizationId: string; userId: string; allowedIds: string[] | null; artifactIds: string[] }) {
        this.assertInited();
        if (!input.artifactIds.length) return [];
        const canRead = artifactScope(input.userId, input.allowedIds) ?? sql`true`;
        return this.db
            .select({
                id: artifacts.id,
                connectionId: artifacts.connectionId,
                resultSetId: artifacts.sourceResultSetId,
                hasResult: sql<boolean>`${resultSets.id} is not null`,
                database: sql<string | null>`coalesce(${resultSets.sourceDatabaseName}, ${workQuerySessions.database})`,
                readable: sql<boolean>`(${canRead}) and ${artifacts.type} = 'result_set' and ${resultSets.attachmentSource} is null
                    and (${resultSets.id} is null or ${resultSets.connectionId} = ${artifacts.connectionId})`,
                available: sql<boolean>`${artifacts.status} = 'ready' and ${resultSets.id} is not null
                    and ${resultSets.status} = 'success' and ${resultSets.dataAvailability} = 'full'
                    and (${resultSets.pinnedAt} is not null
                        or ((${artifacts.expiresAt} is null or ${artifacts.expiresAt} > now()) and (${resultSets.expiresAt} is null or ${resultSets.expiresAt} > now()))
                        or ${reportArtifactReference(input.organizationId, artifacts.id)})`,
            })
            .from(artifacts)
            .leftJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
            .leftJoin(workQuerySessions, and(eq(workQuerySessions.workId, resultSets.workId), eq(workQuerySessions.sessionId, resultSets.sessionId)))
            .where(and(eq(artifacts.organizationId, input.organizationId), inArray(artifacts.id, input.artifactIds)));
    }

    async get(input: {
        organizationId: string;
        artifactId: string;
        allowedIds?: string[] | null;
        userId?: string;
        chatId?: string | null;
        reportSource?: boolean;
    }): Promise<ArtifactDetail> {
        this.assertInited();
        const [row] = await this.db
            .select({
                artifact: artifacts,
                connectionName: connections.name,
                runTitle: works.title,
                comparisonName: comparisons.name,
                resultSet: resultSets,
                legacyDatabase: workQuerySessions.database,
                createdByName: user.name,
            })
            .from(artifacts)
            .leftJoin(connections, and(eq(connections.organizationId, artifacts.organizationId), eq(connections.id, artifacts.connectionId)))
            .leftJoin(works, eq(works.workId, artifacts.workId))
            .leftJoin(comparisons, and(eq(comparisons.organizationId, artifacts.organizationId), eq(comparisons.id, artifacts.comparisonId)))
            .leftJoin(resultSets, and(eq(resultSets.organizationId, artifacts.organizationId), eq(resultSets.id, artifacts.sourceResultSetId)))
            .leftJoin(workQuerySessions, and(eq(workQuerySessions.workId, resultSets.workId), eq(workQuerySessions.sessionId, resultSets.sessionId)))
            .leftJoin(user, eq(user.id, artifacts.createdByActorId))
            .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.id, input.artifactId), artifactScope(input.userId, input.allowedIds, input.chatId)))
            .limit(1);
        if (!row) throw new DatabaseError('Artifact not found', 404);
        if (!canReadAttachmentSource(row.resultSet?.attachmentSource, input.userId, input.chatId)) throw new DatabaseError('Private attachment result unavailable.', 403);
        if (
            row.artifact.expiresAt &&
            row.artifact.expiresAt.getTime() <= Date.now() &&
            !row.resultSet?.pinnedAt &&
            !(await isReportArtifactReferenced(this.db, input.organizationId, input.artifactId))
        )
            throw new DatabaseError('Artifact is no longer available', 404);
        // A saved report may reference an execution that never had a Console tab.
        // This key identifies the source only. New executions still need a real tab.
        const set = row.resultSet;
        const workspaceTarget = resolveArtifactWorkspaceTarget({
            type: row.artifact.type,
            comparisonId: row.artifact.comparisonId,
            artifactWorkId: row.artifact.workId,
            resultSet:
                input.reportSource && set?.sql?.trim() && !set.tabId && !set.attachmentSource && set.status === 'success' ? { ...set, tabId: `report_result_${set.id}` } : set,
        });
        const usedByRows = await this.db
            .select({ findingId: findings.id, workId: findings.workId, title: findings.title })
            .from(findingArtifacts)
            .innerJoin(findings, eq(findings.id, findingArtifacts.findingId))
            .where(and(eq(findingArtifacts.artifactId, row.artifact.id), eq(findings.organizationId, input.organizationId)))
            .orderBy(desc(findings.createdAt));
        return {
            ...this.toSummary({
                ...row,
                rowCount: row.resultSet?.rowCount ?? null,
                resultSetSql: row.resultSet?.sql ?? null,
                pinnedAt: row.resultSet?.pinnedAt ?? null,
                pinnedByActorId: row.resultSet?.pinnedByActorId ?? null,
                usedByCount: usedByRows.length,
            }),
            chartState: row.artifact.chartState,
            resultSet: row.resultSet
                ? {
                      sourceDatabaseName: row.resultSet.sourceDatabaseName ?? row.legacyDatabase,
                      attachmentSource: row.resultSet.attachmentSource,
                      pluginSource: row.resultSet.pluginSource,
                      id: row.resultSet.id,
                      columns: row.resultSet.schemaJson,
                      dataAvailability: row.resultSet.dataAvailability,
                      status: row.resultSet.status,
                      limited: row.resultSet.limited,
                      sql: row.resultSet.sql,
                      previewRowCount: row.resultSet.previewRowCount,
                  }
                : null,
            workspaceTarget,
            downloadUrl: row.artifact.type === 'file' ? `/api/result-set-exports/${encodeURIComponent(row.artifact.resourceId)}` : null,
            usedBy: usedByRows,
        };
    }

    async rename(input: { userId?: string; organizationId: string; artifactId: string; title: string }) {
        this.assertInited();
        await this.get(input);
        const title = input.title.trim();
        if (!title) throw new DatabaseError('Artifact title is required', 400);
        const [row] = await this.db
            .update(artifacts)
            .set({ title: title.slice(0, 160), namingSource: 'manual', namingRequestId: null, updatedAt: new Date() })
            .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.id, input.artifactId)))
            .returning();
        if (!row) throw new DatabaseError('Artifact not found', 404);
        return row;
    }

    async delete(input: { userId?: string; organizationId: string; artifactId: string }) {
        this.assertInited();
        const artifact = await this.get(input);
        return this.db.transaction(async tx => {
            if (artifact.sourceResultSetId) await lockResultSet(tx, input.organizationId, artifact.sourceResultSetId);
            if (await isReportArtifactReferenced(tx, input.organizationId, input.artifactId))
                throw new DatabaseError('This result is retained by a report or report version and cannot be deleted.', 409);
            const [row] = await tx
                .delete(artifacts)
                .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.id, input.artifactId)))
                .returning({ id: artifacts.id, title: artifacts.title });
            if (!row) throw new DatabaseError('Artifact not found', 404);
            return row;
        });
    }

    async pin(input: { userId?: string; organizationId: string; artifactId: string; pinnedByActorId: string | null }) {
        const artifact = await this.get({ organizationId: input.organizationId, artifactId: input.artifactId });
        if (!artifact.sourceResultSetId) throw new DatabaseError('Artifact cannot be pinned because its result set is unavailable', 409);

        const now = new Date();
        await this.db.transaction(async tx => {
            if (!(await lockResultSet(tx, input.organizationId, artifact.sourceResultSetId!))) throw new DatabaseError('Result set not found', 404);
            await tx
                .update(resultSets)
                .set({ expiresAt: null, pinnedAt: now, pinnedByActorId: input.pinnedByActorId, updatedAt: now })
                .where(and(eq(resultSets.organizationId, input.organizationId), eq(resultSets.id, artifact.sourceResultSetId!)));
            await tx
                .update(artifacts)
                .set({ expiresAt: null, updatedAt: now })
                .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.sourceResultSetId, artifact.sourceResultSetId!)));
            await tx
                .update(resultSetExports)
                .set({ expiresAt: null })
                .where(and(eq(resultSetExports.organizationId, input.organizationId), eq(resultSetExports.resultSetId, artifact.sourceResultSetId!)));
        });

        return { id: artifact.id, title: artifact.title };
    }

    async unpin(input: { userId?: string; organizationId: string; artifactId: string }) {
        const artifact = await this.get({ organizationId: input.organizationId, artifactId: input.artifactId });
        if (!artifact.sourceResultSetId) throw new DatabaseError('Artifact cannot be unpinned because its result set is unavailable', 409);

        const [organization] = await this.db.select({ metadata: organizations.metadata }).from(organizations).where(eq(organizations.id, input.organizationId)).limit(1);
        const now = new Date();
        const expiresAt = new Date(now.getTime() + getResultSetRetentionDaysFromOrganizationMetadata(organization?.metadata) * 24 * 60 * 60 * 1000);
        await this.db.transaction(async tx => {
            if (!(await lockResultSet(tx, input.organizationId, artifact.sourceResultSetId!))) throw new DatabaseError('Result set not found', 404);
            if (await isReportResultSetReferenced(tx, input.organizationId, artifact.sourceResultSetId!))
                throw new DatabaseError('This result is retained by a report or report version and cannot be unpinned.', 409);
            await tx
                .update(resultSets)
                .set({ expiresAt, pinnedAt: null, pinnedByActorId: null, updatedAt: now })
                .where(and(eq(resultSets.organizationId, input.organizationId), eq(resultSets.id, artifact.sourceResultSetId!)));
            await tx
                .update(artifacts)
                .set({ expiresAt, updatedAt: now })
                .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.sourceResultSetId, artifact.sourceResultSetId!)));
            await tx
                .update(resultSetExports)
                .set({ expiresAt })
                .where(and(eq(resultSetExports.organizationId, input.organizationId), eq(resultSetExports.resultSetId, artifact.sourceResultSetId!)));
        });

        return { id: artifact.id, title: artifact.title };
    }

    async createChart(input: {
        userId?: string;
        organizationId: string;
        sourceArtifactId: string;
        title?: string | null;
        chartState: ArtifactChartState;
        createdByActorType: string;
        createdByActorId?: string | null;
    }) {
        const source = await this.get({ organizationId: input.organizationId, artifactId: input.sourceArtifactId, userId: input.userId });
        if (!source.sourceResultSetId) throw new DatabaseError('Chart source result set is unavailable', 409);
        const resourceId = `chart_${newEntityId()}`;
        return this.register({
            organizationId: input.organizationId,
            type: 'chart',
            title: input.title ?? `${source.title} chart`,
            status: 'ready',
            resourceId,
            parentArtifactId: source.id,
            sourceResultSetId: source.sourceResultSetId,
            connectionId: source.connectionId,
            workId: source.workId,
            agentRunId: source.agentRunId,
            comparisonId: source.comparisonId,
            sourceType: source.sourceType,
            createdByActorType: input.createdByActorType,
            createdByActorId: input.createdByActorId ?? null,
            chartState: input.chartState,
            expiresAt: source.expiresAt,
        });
    }

    async updateChart(input: { userId?: string; organizationId: string; artifactId: string; chartState: ArtifactChartState }) {
        this.assertInited();
        await this.get(input);
        const [row] = await this.db
            .update(artifacts)
            .set({ chartState: input.chartState, updatedAt: new Date() })
            .where(and(eq(artifacts.organizationId, input.organizationId), eq(artifacts.id, input.artifactId), eq(artifacts.type, 'chart')))
            .returning();
        if (!row) throw new DatabaseError('Chart artifact not found', 404);
        return row;
    }

    async deleteForResultSet(organizationId: string, resultSetId: string) {
        this.assertInited();
        await this.db.transaction(async tx => {
            await lockResultSet(tx, organizationId, resultSetId);
            if (await isReportResultSetReferenced(tx, organizationId, resultSetId))
                throw new DatabaseError('This result is retained by a report or report version and cannot be deleted.', 409);
            await tx.delete(artifacts).where(and(eq(artifacts.organizationId, organizationId), eq(artifacts.sourceResultSetId, resultSetId)));
        });
    }

    async deleteByResource(organizationId: string, type: ArtifactType, resourceId: string) {
        this.assertInited();
        const rows = await this.db
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.organizationId, organizationId), eq(artifacts.type, type), eq(artifacts.resourceId, resourceId)));
        for (const row of rows) await this.delete({ organizationId, artifactId: row.id });
    }

    private toSummary(row: {
        artifact: typeof artifacts.$inferSelect;
        connectionName: string | null;
        runTitle: string | null;
        comparisonName: string | null;
        createdByName: string | null;
        rowCount: number | null;
        resultSetSql?: string | null;
        pinnedAt?: Date | null;
        pinnedByActorId?: string | null;
        usedByCount?: number | null;
    }): ArtifactSummary {
        const retentionDays =
            row.artifact.expiresAt && row.artifact.createdAt
                ? Math.max(1, Math.round((row.artifact.expiresAt.getTime() - row.artifact.createdAt.getTime()) / (24 * 60 * 60 * 1000)))
                : null;
        return {
            ...row.artifact,
            title: displayTitle({ artifact: row.artifact, resultSetSql: row.resultSetSql ?? null }),
            namingSource: row.artifact.namingSource,
            namingRequestId: row.artifact.namingRequestId,
            connectionName: row.connectionName,
            runTitle: row.runTitle,
            comparisonName: row.comparisonName,
            createdByName: row.createdByName,
            rowCount: row.rowCount,
            pinnedAt: row.pinnedAt ?? null,
            pinnedByActorId: row.pinnedByActorId ?? null,
            retentionDays,
            usedByCount: Number(row.usedByCount ?? 0),
        };
    }

    private assertInited() {
        if (!this.db) throw new DatabaseError('Artifacts repository is not initialized', 500);
    }
}
