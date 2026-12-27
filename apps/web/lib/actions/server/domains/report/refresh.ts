import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { randomUUID } from 'node:crypto';
import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkEvidence } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';

import { validateRefreshQuery } from '@/lib/server/report-refresh-query';
import { reportWorkspaceContext } from '@/lib/server/report-workspace-context';
import { validateAnalysisScope } from '@/lib/server/work-documents';
import { assertProjectReport } from '@/lib/server/work-project-context';
import { resolveWorkProject } from '@/lib/server/work-projects';
import { REPORT_SNAPSHOT_ROW_LIMIT } from '@/lib/work-documents/evidence-preview';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { reportEmbeds } from '@/lib/work-documents/report-core';
import { validateWorkingVisual } from '@/lib/work-documents/working-draft';

import { defineWebAction } from '../../define-web-action';
import { readConnection, readData, readReport, writeReport } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { executeSqlActionStream } from '../query/execute-operation';

type Context = ActionContext<WebActionServices>;
const inputSchema = z.object({ documentId: z.string().min(1), revision: z.number().int().positive(), requestId: z.string().uuid() }).strict();
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });

export { validateRefreshQuery } from '@/lib/server/report-refresh-query';

async function rerun(ctx: Context, previous: WorkEvidence, input: { connectionId: string; database: string | null; schema?: string | null; sql: string }) {
    const signal = ctx.signal ?? ctx.services.req?.signal;
    signal?.throwIfAborted();
    const result = await executeSqlActionStream(
        { ...ctx, access: { ...ctx.access, permissions: { ...ctx.access.permissions, sql: { ...ctx.access.permissions.sql, write: false } } } },
        { ...input, sessionId: randomUUID(), source: 'report-workspace', limit: null },
        { signal, onEvent: () => undefined },
    );
    const [set] = result.queryResultSets;
    if (result.queryResultSets.length !== 1 || set.status !== 'success' || set.limited || typeof set.resultSetId !== 'string')
        throw new DatabaseError('Refresh query failed or returned a partial result.', 409);
    const saved = await ctx.services.db.resultSets.readRows({ ...owner(ctx), resultSetId: set.resultSetId, limit: REPORT_SNAPSHOT_ROW_LIMIT });
    if (saved.dataAvailability !== 'full' || !saved.rows.length) throw new DatabaseError('A complete, nonempty result is required to refresh this report.', 409);
    const columns = saved.columns.map(column => column.name);
    if (columns.length !== previous.columns.length || columns.some((column, index) => column !== previous.columns[index]))
        throw new DatabaseError('Result fields changed. Check the query in the SQL workspace.', 409);
    const evidence: WorkEvidence = {
        artifactId: 'artifact_' + set.resultSetId,
        title: previous.title,
        connectionId: input.connectionId,
        connectionName: previous.connectionName,
        sourceDatabaseName: input.database,
        sourceSchemaName: input.schema,
        sql: input.sql,
        capturedAt: new Date().toISOString(),
        runId: null,
        columns,
        columnTypes: saved.columns.map(c => ({ name: c.name, type: String(c.databaseType ?? c.logicalType ?? 'unknown') })),
        rows: saved.rows,
        rowCount: saved.rowCount,
        truncated: (saved.rowCount ?? 0) > saved.rows.length,
    };
    return { evidence, resultSetId: set.resultSetId };
}

export async function refreshReport(ctx: Context, input: z.infer<typeof inputSchema>) {
    requireWorkReportStage('P3');
    requireWorkReportStage('P1');
    const permissions = ctx.access.permissions;
    if (ctx.actor.type !== 'user' || !permissions.sql?.read || !permissions.connection?.read || !permissions.data?.read || !permissions.report?.read || !permissions.report.write)
        throw new DatabaseError('Report refresh access denied.', 403);
    const target = { ...owner(ctx), documentId: input.documentId };
    const db = ctx.services.db;
    const document = await db.workDocuments.get(target);
    const allowed = allowedSources(ctx);
    const scope = await validateAnalysisScope(db, target, document.scope, 'report');
    if (document.scope.connectionIds.some(id => !scope.connectionIds.includes(id) || (allowed && !allowed.includes(id))))
        throw new DatabaseError('Report source unavailable.', 403);
    if (document.scope.projectId) {
        const session = document.chatId ? await db.chat.readSession({ ...target, sessionId: document.chatId }) : null;
        if (!session || session.archivedAt || session.projectId !== document.scope.projectId) throw new DatabaseError('Project access changed.', 403);
        const project = await resolveWorkProject(db, target, session.projectId, session.metadata?.projectSelection, document.scope.projectRevision);
        await assertProjectReport(db, target, { ...project.scope, projectContextId: document.scope.projectContextId }, document, document.chatId);
    }
    const requestKey = 'refresh:' + input.revision + ':' + input.requestId;
    const prior = await db.workDocuments.savedRequest({ ...target, requestKey });
    if (prior) return { revision: prior.revision };
    if (document.archivedAt || document.status !== 'ready' || document.revision !== input.revision)
        throw new DatabaseError('Reload the latest saved report before refreshing.', 409);
    const content = structuredClone(document.content);
    const ids = new Set(content.visuals.map(visual => visual.evidenceId));
    if (!ids.size || ids.size > 20) throw new DatabaseError('Refresh supports 1–20 distinct linked queries.', 400);

    // Check every binding before running any SQL. The client cannot substitute SQL or source identifiers.
    const plan = [];
    for (const artifactId of ids) {
        const { evidence, source } = await reportWorkspaceContext(ctx, { documentId: document.id, revision: document.revision, artifactId });
        if (source.kind !== 'database' || !['sqlite', 'duckdb', 'postgres', 'postgresql'].includes(source.dialect) || !evidence.sql)
            throw new DatabaseError('Refresh needs a saved SQL query on a supported database for every component.', 400);
        if (!document.scope.connectionIds.includes(source.connectionId) || !isAnalysisDatabaseAllowed(document.scope, source.connectionId, source.database))
            throw new DatabaseError('Report source unavailable.', 403);
        await validateRefreshQuery(evidence.sql);
        plan.push({ evidence, query: { connectionId: source.connectionId, database: source.database, schema: source.schema, sql: evidence.sql } });
    }
    for (const { evidence: previous, query } of plan) {
        const { evidence, resultSetId } = await rerun(ctx, previous, query);
        content.evidence.push(evidence);
        for (const visual of content.visuals.filter(item => item.evidenceId === previous.artifactId)) {
            visual.evidenceId = evidence.artifactId;
            validateWorkingVisual(visual, evidence);
            delete visual.chartData;
            if (visual.chartSpec) visual.chartData = await db.resultSets.readChart({ ...owner(ctx), resultSetId, ...visual.chartSpec });
        }
    }
    // Prose, citations and published copies remain bound to their original evidence.
    const refs = referencedEvidence(content.markdown, content.visuals, content.evidenceGroups, content.layouts);
    content.evidence = content.evidence.filter(item => refs.ids.includes(item.artifactId));
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    delete content.agentWrite;
    delete content.workspaceOrigin;
    if (Buffer.byteLength(JSON.stringify(content)) > 4 * 1024 * 1024) throw new DatabaseError('Report snapshots are too large.', 413);
    (ctx.signal ?? ctx.services.req?.signal)?.throwIfAborted();
    const saved = await db.workDocuments.update({
        ...target,
        title: document.title,
        scope: document.scope,
        status: 'ready',
        content,
        source: 'user',
        requestKey,
        expectedRevision: document.revision,
    });
    return { revision: saved.revision };
}

export const reportRefreshAction = defineWebAction({
    id: 'report.refresh',
    domain: 'report',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema,
    outputSchema: z.object({ revision: z.number().int().positive() }),
    scopes: ['query:read', 'write'],
    permissions: [...readReport, ...writeReport, ...readConnection, ...readData, { resource: 'sql', action: 'read' }],
    actors: ['user'],
    audit: { allowInputFields: ['documentId', 'revision', 'requestId'] },
    handler: refreshReport,
});
