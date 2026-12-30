import { redisStudio } from '@/lib/apps/redis-approval';
import { randomUUID } from 'node:crypto';
import { pluginCall } from '@dory/app-host/work-agent';
import type { DBService } from '@dory/database';
import { z } from 'zod';
import { resolveBackgroundAccess } from '../authz/background';
import { RedisBatch, selection, type BatchIO } from './redis-batch';
import { request, workPluginSources, pluginWriteAllowed } from './work-agent';

const store = globalThis as typeof globalThis & { redisTasks?: Map<string, RedisBatch> };
const jobs = (store.redisTasks ??= new Map<string, RedisBatch>());
type Scope = { organizationId: string; userId: string; connectionId: string };
const commands = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('prepare'), plan: selection }),
    z.strictObject({ op: z.literal('status'), page: z.int().nonnegative().max(2000).default(0) }),
    z.strictObject({ op: z.literal('stop'), id: z.uuid() }),
    z.strictObject({ op: z.literal('confirm'), id: z.uuid(), offset: z.int().nonnegative() }),
    z.strictObject({ op: z.literal('change'), method: z.enum(['insert', 'update', 'delete']), params: z.record(z.string(), z.json()) }),
    z.strictObject({ op: z.literal('history') }),
    z.strictObject({ op: z.literal('retry'), id: z.uuid() }),
]);
export async function redisTask(db: DBService, scope: Scope, input: unknown, expected?: string, session?: { version: string; configVersion: number }) {
    const { organizationId, userId, connectionId } = scope;
    const args = commands.parse(input);
    const owner = JSON.stringify([organizationId, userId, connectionId]);
    const access = async () => {
        const rights = await resolveBackgroundAccess(db, organizationId, userId);
        if (!rights?.permissions.work?.write || !pluginWriteAllowed(connectionId)) throw Error('FORBIDDEN');
        return { ...rights, userId, organizationId };
    };
    const source = (await workPluginSources(db, await access())).find(c => c.id === connectionId);
    if (!source?.writable || source.driverId !== 'redis' || !redisStudio(source.appId) || (expected && source.revision !== expected)) throw Error('FORBIDDEN');
    if (session && (session.version !== source.version || session.configVersion !== source.configVersion)) throw Error('FORBIDDEN');
    const revision = source.revision;
    const audit = async (summary: object) => {
        const record = z.object({ id: z.string(), status: z.string() }).parse(summary);
        await db.audit.log({
            ...scope,
            queryId: record.id,
            source: 'task',
            sqlText: 'Redis Studio ' + record.status,
            status: record.status === 'failed' ? 'error' : record.status === 'stopped' ? 'canceled' : 'success',
            extraJson: { redis: summary },
        });
    };
    const io: BatchIO = {
        checkpoint: audit,
        async read(method, params) {
            const call = pluginCall(method, JSON.stringify(params));
            const result = await request(db, await access(), { operation: 'read', connectionId, revision, call });
            return z.object({ data: z.unknown() }).parse(result).data;
        },
        async write(method, params, stopped) {
            const { id, version } = z.object({ id: z.string(), version: z.string() }).parse(params);
            const probe = async () => z.object({ versions: z.tuple([z.string()]) }).parse(await io.read('redisVersions', { keys: [id] })).versions[0];
            if (stopped()) return null;
            const current = await probe();
            if (current === 'error') return 'failed';
            if (current !== version) return 'skipped';
            const call = pluginCall(method, JSON.stringify(params), true);
            const rights = await access();
            if (stopped()) return null;
            try {
                const { affected } = z.object({ affected: z.number() }).parse(await request(db, rights, { operation: 'write', connectionId, revision, call }));
                if (!affected) return 'unchanged';
            } catch (e) {
                if (String(e).includes('SNAPSHOT_CHANGED')) return 'skipped';
                if (String(e).includes('FORBIDDEN')) throw e;
                if (stopped()) return 'unknown';
                // A lost reply is never retried. Stop if the connection cannot be rechecked.
                await probe();
                return 'unknown';
            }
            if (stopped()) return 'unknown';
            const fresh = await access();
            if (stopped()) return 'unknown';
            const result = await request(db, fresh, { operation: 'verify', connectionId, revision, call });
            return z.object({ verdict: z.string() }).parse(result).verdict === 'matched' ? 'success' : 'unknown';
        },
    };
    for (const [id, job] of jobs) if (!['running', 'scanning', 'stopping'].includes(job.status) && Date.now() - job.touched > 3600000) jobs.delete(id);
    const job = jobs.get(owner);
    if (args.op === 'history') {
        const { items } = await db.audit.search({ ...scope, sources: ['task'], limit: 100 });
        const seen = new Set<string>();
        return items.flatMap(row => {
            if (row.connection_id !== connectionId || row.user_id !== userId || row.organizationId !== organizationId) return [];
            const summary = z.object({ id: z.uuid(), status: z.string(), inFlight: z.boolean().optional() }).passthrough().safeParse(row.extra_json?.redis);
            if (!summary.success || seen.has(summary.data.id)) return [];
            const data = summary.data;
            seen.add(data.id);
            if (data.id !== job?.id && ['scanning', 'running', 'ready', 'stopping'].includes(data.status)) {
                data.status = 'interrupted';
                if (data.inFlight) {
                    data.unknown = Number(data.unknown ?? 0) + 1;
                    data.remaining = Math.max(0, Number(data.remaining ?? 1) - 1);
                }
            }
            return [{ ...data, time: row.created_at }];
        });
    }
    if (args.op === 'status') return { revision, task: job?.revision === revision ? job.view(args.page) : null };
    if (args.op === 'change') {
        const call = pluginCall(args.method, JSON.stringify(args.params), true);
        const id = randomUUID();
        await audit({ id, status: 'running', inFlight: true, action: args.method });
        const rights = await access();
        try {
            const { affected } = z.object({ affected: z.number() }).parse(await request(db, rights, { operation: 'write', connectionId, revision, call }));
            const result = affected ? await request(db, rights, { operation: 'verify', connectionId, revision, call }) : { verdict: 'unchanged' };
            const { verdict } = z.object({ verdict: z.string() }).parse(result);
            await audit({ id, status: verdict, inFlight: false, action: args.method });
            return { verdict };
        } catch (error) {
            const status = String(error).includes('SNAPSHOT_CHANGED') ? 'skipped' : 'unknown';
            await audit({ id, status, inFlight: false, action: args.method });
            if (status === 'skipped') throw error;
            return { verdict: 'inconclusive' };
        }
    }
    if (args.op === 'retry') {
        if (!job || job.id !== args.id || job.active || job.revision !== revision || !job.complete) throw Error('FORBIDDEN');
        const keys = job.entries.filter(e => !e.outcome || e.outcome === 'skipped' || e.outcome === 'failed').map(e => e.key);
        const plan = selection.parse({ action: job.plan.action, seconds: job.plan.seconds, keys });
        const next = new RedisBatch(revision, plan, job.limit, io);
        jobs.set(owner, next);
        void next.scan();
        return { id: next.id };
    }
    if (args.op === 'prepare') {
        if (job?.active && job.revision === revision) throw Error('INVALID_REQUEST');
        if (job?.active) void job.stop()?.catch(() => {});
        const limits = z.record(z.string(), z.int().positive().max(100000)).parse(JSON.parse(process.env.DORY_REDIS_BATCH_LIMITS || '{}'));
        const next = new RedisBatch(revision, args.plan, limits[organizationId] ?? limits['*'] ?? 1000, io);
        jobs.set(owner, next);
        void next.scan();
        return { id: next.id, status: 'scanning', instruction: 'Review and approve each batch in Redis Studio. No writes approved.' };
    }
    if (!job || job.id !== args.id || job.revision !== revision) throw Error('FORBIDDEN');
    if (args.op === 'stop') await job.stop();
    else void job.confirm(args.offset);
    return job.summary();
}
