import 'server-only';
import { randomUUID } from 'node:crypto';
import type { ActionContext } from '@dory/actions';
import { studioId, type LanceInput } from '@dory/app-host/lance-agent';
import { normalizeLanceResult, normalizePluginResult, pluginReadInput, type PluginTableResult } from '@dory/app-host/work-agent';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { PluginResultSource } from '@dory/shared/types/plugin-result';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import type { WebActionServices } from '@/lib/actions/server/types';
import { executeLanceRead } from './apps/lance-agent';
import { checkPluginScope, executePluginRead, workPluginSources } from './apps/work-agent';

type Context = ActionContext<WebActionServices>;
type Input = z.infer<typeof pluginReadInput>;
type Snapshot = {
    connectionId: string;
    workId: string;
    database?: string;
    table: PluginTableResult;
    source: PluginResultSource;
    encryptedReplay?: string;
};
type Evidence = { sessionId: string; artifactId: string; resultSetId: string };
type ReadResult = { output: Record<string, unknown>; evidence?: Evidence };
const replay = pluginReadInput.pick({ workId: true, connectionId: true, method: true, args: true, topK: true }).required({ connectionId: true, method: true }).extend({
    organizationId: z.string(),
    userId: z.string(),
    revision: z.string(),
});
const unavailable = () => new DatabaseError('This snapshot cannot be refreshed. Check the original connection, query and permissions.', 409);
const owner = ({ organizationId, userId }: Context) => ({ organizationId, userId });

export function checkWorkMetadata(ctx: Context, connectionId: string) {
    // Metadata checks are independent of query success and never rewrite Markdown.
    const update = async () => {
        const { checkWorkKnowledge } = await import('./knowledge-schema-checks');
        await checkWorkKnowledge(ctx.services.db, { ...owner(ctx), connectionId });
    };
    if (ctx.services.defer) ctx.services.defer(() => update().catch(() => undefined));
    else void update().catch(() => undefined);
}

function provenance(table: PluginTableResult, method: string, { appId, driverId }: Pick<PluginResultSource, 'appId' | 'driverId'>, replayable = false): PluginResultSource {
    const { scope, version, topK, approximate } = table;
    return { appId, driverId, method, scope, replayable, ...(version !== undefined && { version }), ...(topK && { topK }), ...(approximate !== undefined && { approximate }) };
}

function containsPrivateOrTransientInput(value: unknown): boolean {
    if (typeof value === 'string') return /(?:bearer\s|:\/\/[^/\s]*@|[?&](?:token|signature|key|password)=)/i.test(value);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(
        ([key, child]) =>
            /password|passwd|credential|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|signature|cursor|doryPage|vector|embedding|row[_-]?id|lease|snapshot|version/i.test(
                key,
            ) || containsPrivateOrTransientInput(child),
    );
}

export function isPluginDataRead(operation: unknown, method: unknown) {
    return operation === 'read' && typeof method === 'string' && !['listDatabases', 'listTables', 'describeTable', 'describeMetadata'].includes(method);
}

// Reopen each page through the same permission checks and pin the driver revision.
// Only the host can supply connection identity or bind output to a Work.
async function read(ctx: Context, input: Input, ids?: string[], expectedRevision?: string): Promise<{ raw: Record<string, unknown>; snapshot?: Snapshot }> {
    const { connectionId, workId, method, args, topK } = input;
    if (!connectionId || !method || !isPluginDataRead(input.operation, method)) return { raw: await executePluginRead(ctx, input, ids) };
    const { access } = checkPluginScope(ctx, input, ids);
    const sources = await workPluginSources(ctx.services.db, access, ctx.signal);
    const info = sources.find(c => c.id === connectionId);
    if (!info || (expectedRevision && expectedRevision !== info.revision)) throw unavailable();
    const { revision } = info;
    const page = async (params: Pick<Input, 'method' | 'args'>) => {
        const response: Record<string, unknown> = await executePluginRead(ctx, { ...input, ...params }, ids, revision);
        return { connectionId, revision, data: response.data, truncated: response.truncated === true, preview: response.preview, canDescribe: response.canDescribe !== false };
    };
    const first = await page({ method, args });
    const table = await normalizePluginResult(input, first, page, ctx.signal);
    if (!table) {
        if (first.truncated) return { raw: { connectionId, truncated: true, limited: true, preview: first.preview } };
        if (z.object({ kind: z.literal('dory.table.v1') }).safeParse(first.data).success) throw new DatabaseError('Invalid plugin table result.', 422);
        return { raw: { connectionId, data: first.data } };
    }
    const params: Record<string, unknown> = JSON.parse(args ?? '{}');
    const descriptor =
        table.replayable && !table.limited && !containsPrivateOrTransientInput(params) ? replay.parse({ ...owner(ctx), revision, workId, connectionId, method, args, topK }) : null;
    const encryptedReplay = descriptor ? await encrypt(JSON.stringify(descriptor)) : undefined;
    const source = provenance(table, method, info, !!encryptedReplay);
    // Legacy row IDs and write versions are still used by the approval flow.
    const raw = method === 'scan' || method === 'query' ? { data: first.data } : {};
    return { raw, snapshot: { connectionId, workId, source, table, encryptedReplay, database: typeof params.database === 'string' ? params.database : undefined } };
}

async function store(ctx: Context, snapshot: Snapshot, refreshOfResultSetId?: string) {
    const { connectionId, workId, source, table, database, encryptedReplay } = snapshot;
    const { db, agentTurn } = ctx.services;
    const sessionId = randomUUID();
    ctx.signal?.throwIfAborted();
    const saved = await db.resultSets.persistPluginResult({
        ...owner(ctx),
        connectionId,
        workId,
        sessionId,
        source,
        encryptedReplay,
        refreshOfResultSetId,
        sourceDatabaseName: database,
        title: source.driverId + ' · ' + source.method,
        columns: table.columns,
        rows: table.rows,
    });
    const { resultSetId } = saved;
    const artifactId = 'artifact_' + resultSetId;
    try {
        ctx.signal?.throwIfAborted();
        if (refreshOfResultSetId && saved.dataAvailability !== 'full') throw unavailable();
        if (agentTurn && !refreshOfResultSetId) await db.works.registerChatEvidence({ ...owner(ctx), workId, requestId: agentTurn.requestId, artifactId });
    } catch (error) {
        await db.resultSets.deleteResultSet({ ...owner(ctx), resultSetId }).catch(() => undefined);
        throw error;
    }
    checkWorkMetadata(ctx, connectionId);
    return { evidence: { artifactId, resultSetId, sessionId }, dataAvailability: saved.dataAvailability, storageLimitApplied: saved.storageLimitApplied };
}

async function deliver(ctx: Context, raw: Record<string, unknown>, snapshot: Snapshot): Promise<ReadResult> {
    const { table, source, connectionId } = snapshot;
    const { evidence, dataAvailability, storageLimitApplied } = await store(ctx, snapshot);
    const incompleteStorage = dataAvailability !== 'full' && table.rows.length > 0;
    const rows = [];
    let size = 0;
    for (const row of table.rows.slice(0, 50)) {
        size += Buffer.byteLength(JSON.stringify(row));
        if (size > 48000) break;
        rows.push(row);
    }
    const { artifactId, resultSetId } = evidence;
    const output = {
        ...raw,
        ...evidence,
        connectionId,
        columns: table.columns,
        rows,
        rowCount: table.rows.length,
        previewTruncated: rows.length < table.rows.length,
        dataAvailability,
        storageLimitApplied,
        limited: table.limited || incompleteStorage,
        ...(table.reason ? { limitReason: table.reason } : incompleteStorage ? { limitReason: 'storage' } : {}),
        pluginSource: source,
        artifacts: [{ artifactId, resultSetId }],
    };
    return { output, evidence };
}

export async function runPluginRead(ctx: Context, input: Input, ids?: string[]): Promise<ReadResult> {
    const { raw, snapshot } = await read(ctx, input, ids);
    return snapshot ? deliver(ctx, raw, snapshot) : { output: raw };
}

export async function runLanceRead(ctx: Context, input: LanceInput, ids?: string[]): Promise<ReadResult> {
    const raw: Record<string, unknown> = await executeLanceRead(ctx, input, ids);
    const table = normalizeLanceResult(input, raw);
    if (!table || !input.connectionId) return { output: raw };
    const source = provenance(table, table.mode ?? input.operation, { appId: studioId, driverId: 'lancedb' });
    if (table.mode && input.metric) source.metric = input.metric;
    return deliver(ctx, { ...raw, hits: raw.rows }, { workId: input.workId, connectionId: input.connectionId, table, source });
}

export async function rerunPluginResult(ctx: Context, input: { artifactId: string; chatId?: string | null; connectionIds?: string[] }) {
    const { db } = ctx.services;
    if (ctx.actor.type !== 'user' || !ctx.access.permissions.artifact?.read) throw unavailable();
    const artifact = await db.artifacts.get({ ...owner(ctx), artifactId: input.artifactId, chatId: input.chatId, allowedIds: input.connectionIds });
    const { sourceResultSetId, connectionId } = artifact;
    if (
        !sourceResultSetId ||
        !connectionId ||
        !artifact.resultSet?.pluginSource?.replayable ||
        artifact.status !== 'ready' ||
        (artifact.expiresAt && artifact.expiresAt <= new Date())
    )
        throw unavailable();
    const original = await db.resultSets.pluginReplay({ ...owner(ctx), resultSetId: sourceResultSetId });
    if (!original || original.connectionId !== connectionId || original.workId !== artifact.workId) throw unavailable();
    const work = await db.works.getById({ ...owner(ctx), workId: original.workId });
    if (!work || work.archivedAt) throw unavailable();
    const descriptor = await decrypt(original.encrypted)
        .then(text => replay.parse(JSON.parse(text)))
        .catch(() => null);
    if (
        !descriptor ||
        descriptor.userId !== ctx.userId ||
        descriptor.organizationId !== ctx.organizationId ||
        descriptor.workId !== original.workId ||
        descriptor.connectionId !== connectionId ||
        descriptor.method !== original.source.method
    )
        throw unavailable();
    const { workId, method, args, topK, revision } = descriptor;
    const { snapshot } = await read(ctx, { operation: 'read', workId, method, args, topK, connectionId }, input.connectionIds, revision);
    if (
        !snapshot ||
        !snapshot.table.rows.length ||
        !snapshot.source.replayable ||
        snapshot.source.scope !== original.source.scope ||
        snapshot.source.topK !== original.source.topK ||
        snapshot.source.approximate !== original.source.approximate ||
        snapshot.source.driverId !== original.source.driverId ||
        snapshot.source.appId !== original.source.appId
    )
        throw unavailable();
    const {
        evidence: { artifactId, resultSetId },
    } = await store(ctx, snapshot, sourceResultSetId);
    return { artifactId, resultSetId };
}
