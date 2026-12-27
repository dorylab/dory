import { createHash, randomUUID } from 'node:crypto';
import type { DBService } from '@dory/database';
import { resolveConnectionType } from '@dory/drivers/config';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportBinding, RefreshPlan } from '@dory/shared/types/report-automation';
import type { WorkEvidence } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';

import { withCredentiallessDefaultIdentity } from '@/lib/connection/credentialless-identity';
import { ensureConnectionPoolForOrganization, ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { resolveBackgroundAccess } from '@/lib/server/authz/background';
import { getReadonlySqlStatements } from '@/lib/server/mcp/sql-safety';
import { validateRefreshQuery } from '@/lib/server/report-refresh-query';
import { assertProjectReport } from '@/lib/server/work-project-context';
import { resolveWorkProject } from '@/lib/server/work-projects';
import { REPORT_SNAPSHOT_ROW_LIMIT } from '@/lib/work-documents/evidence-preview';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { reportEmbeds } from '@/lib/work-documents/report-core';
import { validateWorkingVisual } from '@/lib/work-documents/working-draft';

type Owner = { organizationId: string; userId: string; documentId: string };
function denied(): never {
    throw new DatabaseError('Refresh authorization unavailable. Check the report, sources and selected identities.', 403);
}
function unsupported(): never {
    throw new DatabaseError('Choose a saved report with 1–20 complete SQL results on supported sources.', 400);
}
export async function inspectRefresh(db: DBService, owner: Owner, revision: number, serviceId?: string) {
    const { organizationId, userId } = owner;
    const report = await db.reportAutomation.refreshSource({ ...owner, revision, serviceId });
    const { content, scope } = report;
    const access = serviceId ? null : await resolveBackgroundAccess(db, organizationId, userId);
    const permissions = access?.permissions;
    if (
        !serviceId &&
        (!access?.isMember || !permissions?.report?.read || !permissions.report.write || !permissions.connection.read || !permissions.data.read || !permissions.sql.read)
    )
        denied();
    if (scope.projectId) {
        if (serviceId) denied();
        const session = report.chatId ? await db.chat.readSession({ ...owner, sessionId: report.chatId }) : null;
        if (!session || session.archivedAt || session.projectId !== scope.projectId) denied();
        const project = await resolveWorkProject(db, owner, session.projectId, session.metadata?.projectSelection, scope.projectRevision);
        await assertProjectReport(db, owner, { ...project.scope, projectContextId: scope.projectContextId }, report, report.chatId);
    }
    const ids = new Set(content.visuals.map(v => v.evidenceId));
    if (!ids.size || ids.size > 20 || content.visuals.some(v => v.chartData && !v.chartSpec)) unsupported();
    const queries = [];
    const sources: { connectionId: string; name: string; identities: { id: string; name: string; fingerprint: string }[] }[] = [];
    for (const id of ids) {
        const evidence = content.evidence.find(e => e.artifactId === id);
        if (!evidence?.connectionId || !evidence.sql || evidence.attachmentSource) unsupported();
        const connectionId = evidence.connectionId;
        if (
            !scope.connectionIds.includes(connectionId) ||
            !isAnalysisDatabaseAllowed(scope, connectionId, evidence.sourceDatabaseName) ||
            (access?.sourceScope && !access.sourceScope.read.includes(connectionId))
        )
            denied();
        const raw = await db.connections.getById(organizationId, connectionId);
        if (!raw) denied();
        const { connection, identities } = withCredentiallessDefaultIdentity(raw);
        const dialect = resolveConnectionType(connection.type);
        if (!['sqlite', 'duckdb', 'postgres', 'postgresql', 'clickhouse'].includes(dialect)) unsupported();
        await validateRefreshQuery(evidence.sql);
        const statements = await getReadonlySqlStatements(evidence.sql, dialect);
        if (statements.length !== 1) unsupported();
        if (!sources.some(s => s.connectionId === connectionId)) {
            const enabled = await db.reportAutomation.availableIdentities(organizationId, connectionId);
            sources.push({
                connectionId,
                name: connection.name,
                identities: identities
                    .filter(identity => !identity.id || enabled.some(i => i.id === identity.id))
                    .map(identity => ({
                        id: identity.id ?? '',
                        name: identity.name || identity.username || '',
                        fingerprint: createHash('sha256')
                            .update(
                                JSON.stringify([
                                    connection.id,
                                    connection.host,
                                    connection.port,
                                    connection.type,
                                    connection.path,
                                    connection.database,
                                    connection.configVersion,
                                    connection.updatedAt,
                                    identity.id,
                                    identity.username,
                                    identity.database,
                                    'updatedAt' in identity ? identity.updatedAt : null,
                                ]),
                            )
                            .digest('hex'),
                    })),
            });
        }
        queries.push({ evidence, connectionId, sql: statements[0].replace(/;\s*$/, '') });
    }
    return { account: report.account, content, scope, sources, queries };
}
type Inspection = Awaited<ReturnType<typeof inspectRefresh>>;
export function bindSources({ sources }: Inspection, selected: Pick<ReportBinding, 'connectionId' | 'identityId'>[]): ReportBinding[] {
    if (selected.length !== sources.length) denied();
    return sources.map(({ connectionId, identities }) => {
        const key = selected.find(b => b.connectionId === connectionId);
        const identity = identities.find(i => i.id === key?.identityId);
        if (!identity) denied();
        return { connectionId, identityId: identity.id, fingerprint: identity.fingerprint };
    });
}
export async function checkGrant(db: DBService, owner: Owner, plan: RefreshPlan) {
    const inspection = await inspectRefresh(db, owner, plan.revision, plan.serviceId);
    const bindings = bindSources(inspection, plan.bindings);
    for (const binding of bindings) {
        const matches = (item: ReportBinding) => item.connectionId === binding.connectionId && item.identityId === binding.identityId && item.fingerprint === binding.fingerprint;
        if (!plan.bindings.some(matches) || (plan.serviceId && !inspection.account?.bindings.some(matches))) denied();
    }
    return inspection;
}

export async function collectRefresh(db: DBService, owner: Owner, plan: RefreshPlan, signal: AbortSignal) {
    const { content, queries } = await checkGrant(db, owner, plan);
    for (const { connectionId, sql, evidence: previous } of queries) {
        signal.throwIfAborted();
        const binding = plan.bindings.find(b => b.connectionId === connectionId);
        if (!binding) denied();
        const pool = plan.serviceId
            ? await ensureConnectionPoolForOrganization(owner.organizationId, connectionId, binding.identityId)
            : await ensureConnectionPoolForUser(owner.userId, owner.organizationId, connectionId, binding.identityId);
        if ((pool.identity.id ?? '') !== binding.identityId) denied();
        const result = await pool.entry.instance.queryWithContext('SELECT * FROM (\n' + sql + '\n) AS dory_refresh LIMIT ' + (REPORT_SNAPSHOT_ROW_LIMIT + 1), {
            database: previous.sourceDatabaseName ?? undefined,
            schema: previous.sourceSchemaName ?? undefined,
            signal,
            statementTimeoutMs: 30000,
            queryId: randomUUID(),
        });
        if (!result.rows?.length || result.rows.length > REPORT_SNAPSHOT_ROW_LIMIT || result.limited) throw new DatabaseError('Incomplete result.', 422);
        const columns = Object.keys(result.rows[0]);
        if (columns.length !== previous.columns.length || columns.some((c, i) => c !== previous.columns[i])) throw new DatabaseError('Result fields changed.', 409);
        const rows: WorkEvidence['rows'] = JSON.parse(JSON.stringify(result.rows, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value)));
        const evidence: WorkEvidence = {
            ...previous,
            sourceArtifactId: previous.artifactId,
            artifactId: 'batch_' + randomUUID(),
            snapshotId: randomUUID(),
            capturedAt: new Date().toISOString(),
            rows,
            rowCount: rows.length,
            truncated: false,
            runId: null,
        };
        content.evidence.push(evidence);
        for (const v of content.visuals.filter(v => v.evidenceId === previous.artifactId)) {
            v.evidenceId = evidence.artifactId;
            validateWorkingVisual(v, evidence);
            if (v.chartSpec) {
                const fields = evidence.columns.map(name => ({ name, databaseType: evidence.columnTypes?.find(c => c.name === name)?.type }));
                const chart = await db.resultSets.readSnapshotChart(v.chartSpec, fields, evidence.rows);
                if (!chart.data.length) throw new DatabaseError('Empty chart result.', 409);
                v.chartData = chart;
            }
        }
    }
    const refs = referencedEvidence(content.markdown, content.visuals, content.evidenceGroups, content.layouts);
    content.evidence = content.evidence.filter(e => refs.ids.includes(e.artifactId));
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    delete content.agentWrite;
    delete content.workspaceOrigin;
    if (Buffer.byteLength(JSON.stringify(content)) > 4 * 1024 * 1024) throw new DatabaseError('Result too large.', 413);
    await checkGrant(db, owner, plan);
    signal.throwIfAborted();
    return content;
}
