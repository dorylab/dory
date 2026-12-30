import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ChartOverride, ChartResultPart } from '@dory/shared/types/chat-chart';
import type { WorkEvidence } from '@dory/shared/types/work-document';
import { effectiveChart, getChartOverride, readStoredChart, validateChartPresentation } from '@dory/shared/utils/chat-chart';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';

import { allowedSources } from '@/lib/actions/server/source-access';
import type { WebActionServices } from '@/lib/actions/server/types';
import { record } from '@/lib/agent-runs/sql-result';
import { REPORT_SNAPSHOT_ROW_LIMIT } from '@/lib/work-documents/evidence-preview';
import { validateWorkingVisual } from '@/lib/work-documents/working-draft';
import { analysisScopeSchema } from '@/lib/work-documents/schema';

import { workPluginSources } from './apps/work-agent';
import { rerunPluginResult } from './plugin-results';

const pluginQueries = { workPluginSources, rerunPluginResult };

type Context = ActionContext<WebActionServices>;
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const denied = () => new DatabaseError('This snapshot cannot be refreshed in this context.', 403);
type Target = { artifactId: string; chatId?: string | null; connectionIds: string[]; projectId?: string | null };
type ChartRefreshInput = { sessionId: string; messageId: string; toolCallId: string; expectedVersion: number; artifactId: string; confirm?: string };
type RefreshedEvidence = WorkEvidence & { pluginSource: NonNullable<WorkEvidence['pluginSource']> };

async function checkedSource(ctx: Context, target: Target) {
    if (ctx.actor.type !== 'user' || !ctx.access.permissions.artifact?.read || !ctx.access.permissions.connection.read || !ctx.access.permissions.data.read) throw denied();
    const db = ctx.services.db;
    const original = await db.artifacts.get({ ...owner(ctx), artifactId: target.artifactId });
    const { connectionId } = original;
    const source = original.resultSet?.pluginSource;
    const allowed = allowedSources(ctx);
    if (!connectionId || !source?.replayable || !target.connectionIds.includes(connectionId) || (allowed && !allowed.includes(connectionId))) throw denied();
    if (target.projectId) {
        const project = await db.workProjects.get({ ...owner(ctx), projectId: target.projectId });
        if (!project.connectionIds.includes(connectionId)) throw denied();
    }
    return { connectionId, source };
}

// Read only the new, immutable result created by the rerun. Never accept client rows.
async function refreshedEvidence(
    ctx: Context,
    target: Target,
    queries: typeof pluginQueries,
    confirmation?: { artifactId: string; resultSetId: string },
): Promise<{ evidence: RefreshedEvidence; resultSetId: string }> {
    const { connectionId, source } = await checkedSource(ctx, target);
    const db = ctx.services.db;
    if (confirmation) {
        // Recheck the live grant when applying a previously previewed result.
        const live = await queries.workPluginSources(db, { ...ctx.access, ...owner(ctx) }, ctx.signal);
        if (!live.some(item => item.id === connectionId && item.driverId === source.driverId && item.appId === source.appId)) throw denied();
    }
    const result = confirmation ?? (await queries.rerunPluginResult(ctx, { artifactId: target.artifactId, chatId: target.chatId, connectionIds: [connectionId] }));
    const artifact = await db.artifacts.get({ ...owner(ctx), artifactId: result.artifactId });
    const next = artifact.resultSet?.pluginSource;
    if (
        artifact.id === target.artifactId ||
        artifact.connectionId !== connectionId ||
        !artifact.resultSet ||
        artifact.resultSet.id !== result.resultSetId ||
        !next ||
        next.method !== source.method ||
        next.driverId !== source.driverId ||
        next.appId !== source.appId
    )
        throw denied();
    const data = await db.resultSets.readRows({ ...owner(ctx), resultSetId: result.resultSetId, limit: REPORT_SNAPSHOT_ROW_LIMIT });
    if (data.dataAvailability !== 'full' || !data.rows.length || artifact.resultSet.limited || data.limited || next.scope === 'partial') {
        throw new DatabaseError('The new result is empty or incomplete. The previous snapshot is unchanged.', 409);
    }
    const rowCount = data.rowCount ?? artifact.rowCount;
    return {
        resultSetId: result.resultSetId,
        evidence: {
            artifactId: artifact.id,
            title: artifact.title,
            connectionId,
            connectionName: artifact.connectionName,
            sql: null,
            capturedAt: new Date(artifact.createdAt).toISOString(),
            runId: artifact.workId,
            pluginSource: next,
            columns: data.columns.map(column => column.name),
            rows: data.rows,
            rowCount,
            truncated: (rowCount ?? data.rows.length) > data.rows.length,
        },
    };
}

export async function refreshReportComponent(ctx: Context, input: { documentId: string; componentId: string; artifactId: string }, queries = pluginQueries) {
    const document = await ctx.services.db.workDocuments.get({ ...owner(ctx), documentId: input.documentId });
    const evidence = document.content.evidence.find(item => item.artifactId === input.artifactId);
    const component = document.content.visuals.find(item => item.id === input.componentId && item.evidenceId === input.artifactId);
    if (
        document.archivedAt ||
        !evidence?.connectionId ||
        !evidence.pluginSource?.replayable ||
        !document.scope.connectionIds.includes(evidence.connectionId) ||
        !component ||
        component.chartSpec
    )
        throw denied();
    // The existing report editor owns confirmation and revision-checked saving.
    const refreshed = await refreshedEvidence(
        ctx,
        { artifactId: input.artifactId, chatId: document.chatId, connectionIds: [evidence.connectionId], projectId: document.scope.projectId },
        queries,
    );
    validateWorkingVisual(component, refreshed.evidence);
    return refreshed.evidence;
}

const receiptSchema = z.object({ binding: z.string(), artifactId: z.string(), resultSetId: z.string(), expires: z.number() });
async function confirmRefresh(token: string, binding: string) {
    try {
        const receipt = receiptSchema.parse(JSON.parse(await decrypt(token)));
        if (receipt.binding === binding && receipt.expires > Date.now()) return receipt;
    } catch {
        // Reject malformed and expired previews identically.
    }
    throw new DatabaseError('The refresh preview expired or changed. Refresh again.', 409);
}

export async function refreshChatChart(
    ctx: Context,
    input: ChartRefreshInput,
    queries = pluginQueries,
): Promise<{ preview: ChartResultPart; confirm: string } | { entry: ChartOverride }> {
    const db = ctx.services.db;
    const { sessionId, messageId, toolCallId, expectedVersion, artifactId } = input;
    const session = await db.chat.readSession({ ...owner(ctx), sessionId });
    if (!session || session.archivedAt) throw denied();
    const scope = analysisScopeSchema.safeParse(session.metadata?.analysisScope);
    const connectionIds = scope.success ? scope.data.connectionIds : session.connectionId ? [session.connectionId] : [];
    const message = await db.chat.readChartMessage({ ...owner(ctx), sessionId, messageId });
    if (!message || message.role !== 'assistant' || (message.metadata?.responseStatus && message.metadata.responseStatus !== 'completed')) throw denied();
    const part = message.parts.map(record).find(item => (item.toolCallId ?? item.callId) === toolCallId && readStoredChart(item));
    const original = readStoredChart(part);
    if (!original || !original.data.length || (original.dataState && original.dataState !== 'ready')) throw denied();
    const current = getChartOverride(message.metadata, toolCallId);
    const chart = effectiveChart(original, message.metadata, toolCallId);
    if (current.version !== expectedVersion) throw new DatabaseError('This chart has changed. Reload before refreshing.', 409);
    if (chart.source?.artifactId !== artifactId || !chart.source.pluginSource?.replayable) throw denied();
    const binding = JSON.stringify(['chat.chart.refresh', ctx.organizationId, ctx.userId, sessionId, messageId, toolCallId, expectedVersion, artifactId]);
    const receipt = input.confirm ? await confirmRefresh(input.confirm, binding) : undefined;
    const { evidence, resultSetId } = await refreshedEvidence(ctx, { artifactId, chatId: sessionId, connectionIds, projectId: session.projectId }, queries, receipt);
    const snapshot = {
        data: evidence.rows,
        source: {
            artifactId: evidence.artifactId,
            pluginSource: evidence.pluginSource,
            columns: evidence.columns,
            truncated: evidence.truncated,
            rowCount: evidence.rowCount ?? undefined,
        },
    };
    const preview = { ...chart, ...snapshot };
    if (validateChartPresentation(preview)) throw new DatabaseError('The refreshed result no longer fits this chart. The previous snapshot is unchanged.', 409);
    if (!receipt) {
        const confirm = await encrypt(JSON.stringify({ binding, artifactId: evidence.artifactId, resultSetId, expires: Date.now() + 10 * 60 * 1000 }));
        return { preview, confirm };
    }
    const entry = await db.chat.updateChartPresentation({ ...owner(ctx), sessionId, messageId, toolCallId, expectedVersion, presentation: current.presentation, snapshot });
    return { entry };
}
