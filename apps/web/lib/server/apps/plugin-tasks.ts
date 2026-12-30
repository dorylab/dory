import { batchPlan, pluginTaskRequest, type MutationCommand, workVerificationSchema } from '@getdory/app-protocol';
import { randomUUID } from 'node:crypto';
import { pluginCall } from '@dory/app-host/work-agent';
import type { DBService } from '@dory/database';
import { z } from 'zod';
import { resolveBackgroundAccess } from '../authz/background';
import { PluginBatch, type BatchIO } from './plugin-batch';
import { request, workPluginSources, pluginWriteAllowed } from './work-agent';

const store = globalThis as typeof globalThis & { pluginTasks?: Map<string, PluginBatch> };
const jobs = (store.pluginTasks ??= new Map<string, PluginBatch>());
type Scope = { organizationId: string; userId: string; connectionId: string };
export async function pluginTask(
    db: DBService,
    scope: Scope,
    input: unknown,
    expected?: string,
    session?: { appId: string; version: string; configVersion: number; guestGuard?: () => boolean },
) {
    const { organizationId, userId, connectionId } = scope;
    const args = pluginTaskRequest.parse(input);
    const owner = JSON.stringify([organizationId, userId, connectionId]);
    const access = async () => {
        // Recheck before every scan, write and verification, including jobs running off-page.
        if (session?.guestGuard && !session.guestGuard()) throw Error('FORBIDDEN');
        const rights = await resolveBackgroundAccess(db, organizationId, userId);
        if (!rights?.permissions.work?.write || !pluginWriteAllowed(connectionId)) throw Error('FORBIDDEN');
        return { ...rights, userId, organizationId };
    };
    const source = (await workPluginSources(db, await access())).find(c => c.id === connectionId);
    if (!source?.writable || !source.mutations || (expected && source.revision !== expected)) throw Error('FORBIDDEN');
    if (session && (session.appId !== source.appId || session.version !== source.version || session.configVersion !== source.configVersion)) throw Error('FORBIDDEN');
    const revision = source.revision;
    const batch = source.mutations.batch;
    if (args.op !== 'change' && args.op !== 'status' && args.op !== 'history' && !batch) throw Error('FORBIDDEN');
    const audit = async (summary: object) => {
        const record = z.object({ id: z.string(), status: z.string() }).parse(summary);
        await db.audit.log({
            ...scope,
            queryId: record.id,
            source: 'task',
            sqlText: 'Plugin task ' + record.status,
            status: record.status === 'failed' ? 'error' : record.status === 'stopped' ? 'canceled' : 'success',
            extraJson: { pluginTask: summary, appId: source.appId },
        });
    };
    async function execute(change: MutationCommand, stopped: () => boolean) {
        const call = pluginCall(change.method, JSON.stringify(change.params), true);
        const rights = await access();
        if (stopped()) return null;
        const { affected } = z.object({ affected: z.int().min(0).max(1) }).parse(await request(db, rights, { operation: 'write', connectionId, revision, call }));
        if (!affected) return 'unchanged';
        if (stopped()) return 'inconclusive';
        const fresh = await access();
        if (stopped()) return 'inconclusive';
        return workVerificationSchema.parse(await request(db, fresh, { operation: 'verify', connectionId, revision, call })).verdict;
    }
    const io: BatchIO = {
        checkpoint: audit,
        async plan(plan, cursor) {
            if (!batch) throw Error('FORBIDDEN');
            const call = pluginCall(batch.planner, JSON.stringify({ plan, cursor }));
            return request(db, await access(), { operation: 'plan', connectionId, revision, call });
        },
        async write(change, stopped) {
            try {
                const result = await execute(change, stopped);
                if (result === null || result === 'unchanged') return result;
                return result === 'matched' ? 'success' : 'unknown';
            } catch (error) {
                if (String(error).includes('SNAPSHOT_CHANGED')) return 'skipped';
                if (String(error).includes('FORBIDDEN')) throw error;
                return 'unknown';
            }
        },
    };
    for (const [id, job] of jobs) if (!['running', 'scanning', 'stopping'].includes(job.status) && Date.now() - job.touched > 3600000) jobs.delete(id);
    const job = jobs.get(owner);
    if (args.op === 'history') {
        const { items } = await db.audit.search({ ...scope, sources: ['task'], limit: 100 });
        const seen = new Set<string>();
        return items.flatMap(row => {
            if (row.extra_json?.appId !== source.appId) return [];
            if (row.connection_id !== connectionId || row.user_id !== userId || row.organizationId !== organizationId) return [];
            const summary = z.object({ id: z.uuid(), status: z.string(), inFlight: z.boolean().optional() }).passthrough().safeParse(row.extra_json?.pluginTask);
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
        const id = randomUUID();
        await audit({ id, status: 'running', inFlight: true, action: args.change.method });
        try {
            const verdict = (await execute(args.change, () => false)) ?? 'inconclusive';
            await audit({ id, status: verdict, inFlight: false, action: args.change.method });
            return { verdict };
        } catch (error) {
            const status = String(error).includes('SNAPSHOT_CHANGED') ? 'skipped' : 'unknown';
            await audit({ id, status, inFlight: false, action: args.change.method });
            if (status === 'skipped') throw error;
            return { verdict: 'inconclusive' };
        }
    }
    if (args.op === 'retry') {
        if (!job || job.id !== args.id || job.active || job.revision !== revision || !job.complete) throw Error('FORBIDDEN');
        const ids = job.entries.filter(e => !e.outcome || e.outcome === 'skipped' || e.outcome === 'failed').map(e => e.id);
        const plan = batchPlan.parse({ action: job.plan.action, options: job.plan.options, ids });
        const next = new PluginBatch(revision, plan, job.limit, io);
        jobs.set(owner, next);
        void next.scan();
        return { id: next.id };
    }
    if (args.op === 'prepare') {
        if (job?.active && job.revision === revision) throw Error('INVALID_REQUEST');
        if (job?.active) void job.stop()?.catch(() => {});
        const limits = z.record(z.string(), z.int().positive().max(100000)).parse(JSON.parse(process.env.DORY_PLUGIN_BATCH_LIMITS || '{}'));
        const next = new PluginBatch(revision, args.plan, limits[organizationId] ?? limits['*'] ?? 1000, io);
        jobs.set(owner, next);
        void next.scan();
        return { id: next.id, status: 'scanning', instruction: 'Review and approve each batch in the plugin workspace. No writes approved.' };
    }
    if (!job || job.id !== args.id || job.revision !== revision) throw Error('FORBIDDEN');
    if (args.op === 'stop') await job.stop();
    else void job.confirm(args.offset);
    return job.summary();
}
