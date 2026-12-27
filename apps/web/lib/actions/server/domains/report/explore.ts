import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { randomUUID } from 'node:crypto';
import type { ActionContext } from '@dory/actions';
import { recordBatchToSerializableRows } from '@dory/data-plane';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkEvidence } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { getReadonlySqlStatements } from '@/lib/server/mcp/sql-safety';
import { inspectReportEvidence, readReportEvidenceRows } from '@/lib/server/report-evidence';
import { reportWorkspaceContext } from '@/lib/server/report-workspace-context';
import { runWithSqlAudit } from '@/lib/server/sql-audit';
import { validateAnalysisScope } from '@/lib/server/work-documents';
import { assertProjectReport } from '@/lib/server/work-project-context';
import { resolveWorkProject } from '@/lib/server/work-projects';
import { dashboardFilters, matchingRows, selectedFilterSchema, visiblePage } from '@/lib/work-documents/report-dashboard';
import type { ReportFilter } from '@/lib/work-documents/report-explore';
import { reportLayoutItems } from '@/lib/work-documents/report-layout';

import { defineWebAction } from '../../define-web-action';
import { readData, readReport } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { validateRefreshQuery } from '@/lib/server/report-refresh-query';

const maxRows = 25_000;
const maxBytes = 8 * 1024 * 1024;
const controllerTimeout = 20_000;
const active = new Map<string, number>();
const quota = new Map<string, number[]>();
const schema = z
    .object({
        documentId: z.string().min(1),
        revision: z.number().int().positive(),
        componentId: z.string().min(1),
        placementId: z.string().min(1).max(200).optional(),
        artifactId: z.string().min(1),
        snapshotId: z.string().min(1),
        mode: z.enum(['retained', 'requery']),
        filters: z.array(selectedFilterSchema).max(20),
    })
    .strict();
export type ExploreReportInput = z.infer<typeof schema>;
type Context = ActionContext<WebActionServices>;

function rejectScope(): never {
    throw new DatabaseError('Dashboard access denied.', 403);
}
function tooLarge(): never {
    throw new DatabaseError('Narrow the query to at most 25,000 rows and 8 MB.', 413);
}
export function supportsDashboardQuery(dialect: string): dialect is 'sqlite' | 'duckdb' | 'postgres' | 'clickhouse' {
    return dialect === 'duckdb' || dialect === 'postgres' || dialect === 'sqlite' || dialect === 'clickhouse';
}

function validateColumns(source: WorkEvidence, filters: ReportFilter[]) {
    for (const filter of filters) {
        if (!source.columns.includes(filter.column) || (filter.values.length ? filter.from || filter.through : !filter.from && !filter.through))
            throw new DatabaseError('Invalid report filter.', 400);
    }
}

// Only wrap an authenticated server snapshot. Identifiers must be real result fields.
// Values never become SQL text, including dates, single quotes or unicode.
export function parameterizedReportQuery(dialect: 'sqlite' | 'duckdb' | 'postgres' | 'clickhouse', source: WorkEvidence, filters: ReportFilter[]) {
    validateColumns(source, filters);
    const sql = source.sql?.trim().replace(/;$/, '');
    if (!sql || /;|--|\/\*|\$\d+|\?|\{[^}]+\}/.test(sql)) throw new DatabaseError('This query cannot be wrapped safely.', 400);
    const params: string[] = [];
    function param(value: string) {
        params.push(value);
        if (dialect === 'postgres') return '$' + params.length;
        if (dialect === 'clickhouse') return '{p' + params.length + ':String}';
        return '?';
    }
    const conditions = filters.flatMap(filter => {
        if (!/^[\p{L}_][\p{L}\p{N}_ ]{0,127}$/u.test(filter.column)) throw new DatabaseError('Unsupported result column.', 400);
        const name = '"' + filter.column + '"';
        const text = dialect === 'clickhouse' ? 'toString(' + name + ')' : 'CAST(' + name + ' AS VARCHAR)';
        if (filter.values.length) return [text + ' IN (' + filter.values.map(param).join(', ') + ')'];
        const date = 'substr(' + text + ', 1, 10)';
        return [...(filter.from ? [date + ' >= ' + param(filter.from)] : []), ...(filter.through ? [date + ' <= ' + param(filter.through)] : [])];
    });
    return {
        sql: 'SELECT * FROM (\n' + sql + '\n) AS dory_dashboard' + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') + ' LIMIT ' + (maxRows + 1),
        params: !params.length ? undefined : dialect === 'clickhouse' ? Object.fromEntries(params.map((value, index) => ['p' + (index + 1), value])) : params,
    };
}

function acquire(actor: string) {
    const now = Date.now();
    for (const [key, times] of quota) if (times[times.length - 1] <= now - 60_000) quota.delete(key);
    const recent = (quota.get(actor) ?? []).filter(time => time > now - 60_000);
    if ((active.get(actor) ?? 0) >= 2 || recent.length >= 12) throw new DatabaseError('Too many simultaneous queries. Retry in a minute.', 429);
    quota.set(actor, [...recent, now]);
    active.set(actor, (active.get(actor) ?? 0) + 1);
    return () => {
        const n = (active.get(actor) ?? 1) - 1;
        if (n) active.set(actor, n);
        else active.delete(actor);
    };
}

export async function exploreReport(ctx: Context, input: ExploreReportInput) {
    requireWorkReportStage('P3');
    const permissions = ctx.access.permissions;
    if (ctx.actor.type !== 'user' || !ctx.access.isMember || !permissions.report?.read || !permissions.data?.read || !permissions.connection?.read) rejectScope();
    try {
        return await inspectFilteredRows(ctx, input);
    } catch (error) {
        const denied = error instanceof DatabaseError && [401, 403, 404].includes(error.code);
        if (input.filters.length && !denied && !ctx.signal?.aborted && !ctx.services.req?.signal?.aborted) {
            await ctx.services.db.workDocuments.metrics.record('filterFailed', { organizationId: ctx.organizationId, userId: ctx.userId, documentId: input.documentId });
        }
        throw error;
    }
}

async function inspectFilteredRows(ctx: Context, input: ExploreReportInput) {
    const permissions = ctx.access.permissions;
    const { db } = ctx.services;
    const owner = { organizationId: ctx.organizationId, userId: ctx.userId };
    const target = { ...owner, documentId: input.documentId };
    const document = await db.workDocuments.getVersion({ ...target, revision: input.revision });
    if (document.archivedAt || document.status !== 'ready') rejectScope();
    const selected = document.content.visuals.find(item => item.id === input.componentId && item.evidenceId === input.artifactId);
    const visible = reportLayoutItems(document.content, 'dashboard').items.filter(item => !item.placement.hidden && visiblePage(document.content, item.placement));
    const visibleIds = new Set(visible.map(item => item.block.visualId));
    if (!selected || !visibleIds.has(selected.id)) rejectScope();
    const placements = visible.filter(
        ({ block, placement }) =>
            (input.placementId ? placement.id === input.placementId : block.visualId === selected.id) && (placement.binding?.sourceVisualId ?? block.visualId) === selected.id,
    );
    if (!placements.length) rejectScope();
    const { source, evidence } = await reportWorkspaceContext(ctx, input);
    if (evidence.snapshotId !== input.snapshotId) rejectScope();
    const allowed = allowedSources(ctx);
    const access = await validateAnalysisScope(db, owner, document.scope, 'report');
    if (source.kind === 'database') {
        if (
            !document.scope.connectionIds.includes(source.connectionId) ||
            !access.connectionIds.includes(source.connectionId) ||
            (allowed && !allowed.includes(source.connectionId)) ||
            !isAnalysisDatabaseAllowed(document.scope, source.connectionId, source.database)
        )
            rejectScope();
    } else if (source.kind !== 'attachment' || allowed) rejectScope();
    if (document.scope.projectId) {
        const session = document.chatId ? await db.chat.readSession({ ...owner, sessionId: document.chatId }) : null;
        if (!session || session.archivedAt || session.projectId !== document.scope.projectId) rejectScope();
        const { scope } = await resolveWorkProject(db, owner, session.projectId, session.metadata?.projectSelection, document.scope.projectRevision);
        await assertProjectReport(db, owner, { ...scope, projectContextId: document.scope.projectContextId }, document, document.chatId);
    }
    validateColumns(evidence, input.filters);
    if (input.filters.length) {
        // Derive automatic dimensions from the saved visible sources, never the client's field list.
        const configured = dashboardFilters(
            document.content,
            visible.flatMap(({ block, placement }) => {
                const id = placement.binding?.sourceVisualId ?? block.visualId;
                if (!id || !visibleIds.has(id)) return [];
                const visual = document.content.visuals.find(item => item.id === id);
                const source = visual && document.content.evidence.find(item => item.artifactId === visual.evidenceId);
                return source ? [source] : [];
            }),
        );
        // A single placement must allow the entire filter set. Never combine page-local grants.
        const supported = placements.some(({ placement }) =>
            input.filters.every(filter =>
                configured.some(definition => {
                    if (definition.pageId && definition.pageId !== (placement.pageId ?? document.content.layouts?.dashboardPages?.[0]?.id)) return false;
                    const mapped = placement.binding?.filters?.find(item => item.filterId === definition.id);
                    if ((mapped?.column ?? (placement.binding?.filters ? null : definition.column)) !== filter.column) return false;
                    return definition.kind === 'date'
                        ? !filter.values.length
                        : filter.values.length > 0 && (!definition.allowed?.length || filter.values.every(v => definition.allowed!.includes(v)));
                }),
            ),
        );
        if (!supported) rejectScope();
    }
    const clientSignal = ctx.signal ?? ctx.services.req?.signal;
    const timeout = AbortSignal.timeout(controllerTimeout);
    const signal = clientSignal ? AbortSignal.any([clientSignal, timeout]) : timeout;
    signal.throwIfAborted();
    const rows: WorkEvidence['rows'] = [];
    let bytes = 0;
    const append = (page: WorkEvidence['rows']) => {
        signal.throwIfAborted();
        bytes += Buffer.byteLength(JSON.stringify(page));
        if (bytes > maxBytes || rows.length + page.length > maxRows) tooLarge();
        rows.push(...page);
    };
    if (input.mode === 'retained') {
        const inspection = await inspectReportEvidence(ctx, input);
        if (!inspection.fullResultAvailable) throw new DatabaseError('The complete saved result is unavailable.', 409);
        for (;;) {
            const page = await readReportEvidenceRows(ctx, { ...input, offset: rows.length, limit: 1000 });
            if (page.rowCount == null || page.columns.length !== evidence.columns.length || page.columns.some((name, i) => name !== evidence.columns[i]))
                throw new DatabaseError('Result fields changed.', 409);
            if (page.rowCount > maxRows) tooLarge();
            append(page.rows);
            if (rows.length === page.rowCount) break;
            if (!page.rows.length || rows.length > page.rowCount) throw new DatabaseError('Incomplete result.', 409);
        }
    } else {
        if (!permissions.sql?.read || source.kind !== 'database' || !evidence.sql) rejectScope();
        if (!supportsDashboardQuery(source.dialect)) throw new DatabaseError('Only saved results are supported for this source.', 422);
        if (!input.filters.length) throw new DatabaseError('Choose a filter before rerunning the query.', 400);
        if ((await db.workDocuments.get(target)).revision !== input.revision) throw new DatabaseError('Open the latest report before rerunning a query.', 409);
        await validateRefreshQuery(evidence.sql);
        if ((await getReadonlySqlStatements(evidence.sql, source.dialect)).length !== 1) rejectScope();
        const query = parameterizedReportQuery(source.dialect, evidence, input.filters);
        const release = acquire(JSON.stringify([ctx.organizationId, ctx.userId]));
        try {
            const { entry } = await ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, source.connectionId, null);
            if (entry.instance.config.type !== source.dialect || !entry.instance.capabilities.dataReader)
                throw new DatabaseError('Streaming is not available for this source.', 422);
            const queryId = randomUUID();
            await runWithSqlAudit(
                { ...owner, source: 'user_sql_console', connectionId: source.connectionId, databaseName: source.database, queryId, extraJson: { actionId: 'report.explore' } },
                async () => {
                    signal.throwIfAborted();
                    const stream = await entry.instance.readQuery(
                        {
                            ...query,
                            context: { database: source.database ?? undefined, schema: source.schema ?? undefined, signal, queryId, statementTimeoutMs: controllerTimeout },
                        },
                        { signal, batchRows: 1000, batchBytes: 1_048_576 },
                    );
                    try {
                        const columns = stream.schema.fields.map(item => item.name);
                        if (stream.metadata.limited || columns.length !== evidence.columns.length || columns.some((name, i) => name !== evidence.columns[i]))
                            throw new DatabaseError('Result changed or incomplete.', 409);
                        for await (const batch of stream.batches()) append(recordBatchToSerializableRows(batch));
                        if ((stream.rowCount != null && stream.rowCount !== rows.length) || stream.metadata.limited) throw new DatabaseError('Incomplete result.', 409);
                    } finally {
                        await stream.close();
                    }
                },
            );
        } finally {
            release();
        }
    }
    signal.throwIfAborted();
    const filtered = matchingRows({ ...evidence, rows, rowCount: rows.length, truncated: false }, input.filters);
    if (!filtered) throw new DatabaseError('Invalid report filter.', 400);
    if (input.filters.length) {
        // Retained rows are expected to shrink. Only a requery was already filtered at the source.
        const mismatch = input.mode === 'requery' && filtered.length !== rows.length;
        await db.workDocuments.metrics.record(mismatch ? 'mismatch' : 'filtered', target);
    }
    return { rows: filtered, capturedAt: input.mode === 'requery' ? new Date().toISOString() : evidence.capturedAt };
}
export const reportExploreAction = defineWebAction({
    id: 'report.explore',
    domain: 'report',
    kind: 'query',
    risk: 'read',
    actors: ['user'],
    scopes: ['query:read'],
    permissions: [...readReport, ...readData, { resource: 'connection', action: 'read' }],
    inputSchema: schema,
    outputSchema: z.custom<Awaited<ReturnType<typeof exploreReport>>>(),
    audit: { allowInputFields: ['documentId', 'revision', 'componentId', 'mode'] },
    handler: exploreReport,
});
