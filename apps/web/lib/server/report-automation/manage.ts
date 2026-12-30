import { requireWorkReportStage, reportJobMode } from '@/lib/server/work-report-rollout';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { acceptsFiles, reportChannels, reportFormats, type AutomationView, type ReportPlan, type DeliveryPlan, type ScheduleView } from '@dory/shared/types/report-automation';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { reportSlot } from '@dory/shared/utils/report-cadence';
import { z } from 'zod';
import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import { refreshMaintenance } from '@/lib/server/maintenance';
import { requireDeliveryGrant, shareDenied } from '@/lib/server/share-delivery';
import { authorizedPublication, generatePreview, origin, renderFiles } from './delivery';
import { bindSources, checkGrant, collectRefresh, inspectRefresh } from './refresh';
import { invalidTarget, resolveTarget, webhook } from './transport';

type Viewer = { userId: string; organizationId: string; admin: boolean };
const name = z.string().trim().min(1).max(90);
const documentId = z.string().min(1).max(180);
const revision = z.number().int().positive();
const id = z.string().uuid();
const cadence = z
    .object({
        frequency: z.enum(['hourly', 'daily', 'weekly']),
        minute: z.number().int().min(0).max(59),
        hour: z.number().int().min(0).max(23),
        weekday: z.number().int().min(0).max(6),
        zone: z.string().min(1).max(80),
    })
    .strict();
const form = z
    .object({
        action: z.enum(['create', 'authorize', 'preview', 'rebind']),
        id: id.optional(),
        expected: z.string().datetime().optional(),
        documentId,
        revision: revision.optional(),
        shareId: id.optional(),
        name,
        cadence,
        serviceId: id.optional(),
        bindings: z.array(z.object({ connectionId: documentId, identityId: z.string().max(160) }).strict()).max(20),
        card: z.boolean().optional(),
        template: z.string().trim().max(200),
        channel: z.enum(reportChannels),
        target: z.string().trim().max(2048),
        formats: z.array(z.enum(reportFormats)).min(1).max(5),
        groupApproved: z.boolean(),
    })
    .strict();
const change = z.object({ action: z.enum(['pause', 'run', 'resume', 'cancel', 'batch', 'read', 'ack']), id, expected: z.string().datetime(), runId: id.optional() }).strict();
const manual = z
    .object({
        action: z.literal('snapshot'),
        documentId,
        revision,
        requestId: id,
        previousId: z.string().max(180).nullable(),
        bindings: form.shape.bindings,
    })
    .strict();
const commands = z.union([form, change, manual, z.object({ action: z.literal('latest'), documentId, revision }).strict(), z.object({ action: z.literal('disable'), id }).strict()]);
const disabled = () => reportJobMode() === 'none';
export async function schedules(db: DBService, viewer: Viewer, target?: { documentId: string; revision: number }): Promise<AutomationView> {
    const accounts = viewer.admin
        ? (await db.reportAutomation.accounts(viewer.organizationId)).map(({ id, name, documentId, revision }) => ({ id, name, documentId, revision }))
        : [];
    const jobs: ScheduleView[] = [];
    for (const job of await db.reportAutomation.list(viewer)) {
        const { id, documentId, name, state, reason, cadence, serviceId, plan } = job;
        let revoked = false;
        if (plan.kind === 'delivery') {
            try {
                await authorizedPublication(db, { ...viewer, documentId }, { ...plan, formats: ['link'] });
            } catch {
                revoked = true;
            }
        }
        jobs.push({
            id,
            documentId,
            name: revoked ? '—' : name,
            state,
            reason: revoked ? 'access' : reason,
            cadence,
            serviceId,
            actor: accounts.find(a => a.id === serviceId)?.name ?? serviceId ?? job.userId,
            updatedAt: job.updatedAt.toISOString(),
            lastSuccess: job.lastSuccess?.toISOString() ?? null,
            nextAt: job.nextAt.toISOString(),
            busy: !!job.runNow || !!job.leaseUntil,
            ...(plan.kind === 'refresh'
                ? { revision: plan.revision }
                : {
                      channel: plan.channel,
                      shareId: plan.shareId,
                      ...(revoked ? {} : { card: plan.card, formats: plan.formats, target: plan.recipientEmail, template: plan.template }),
                  }),
            runs: job.runs
                .filter(r => r.state !== 'accepted' || (!revoked && (plan.kind !== 'delivery' || plan.channel !== 'inbox' || plan.inbox?.some(item => item.runId === r.id))))
                .map(({ id, state, batchId, scheduledAt, finishedAt, readAt, reason, actorId, changedBy }) => ({
                    id,
                    state,
                    batchId,
                    scheduledAt: scheduledAt.toISOString(),
                    finishedAt: finishedAt?.toISOString() ?? null,
                    readAt: readAt?.toISOString() ?? null,
                    reason,
                    actorId,
                    changedBy,
                })),
        });
    }
    const view: AutomationView = { enabled: !disabled(), admin: viewer.admin, jobs, accounts, sources: [] };
    if (target) {
        try {
            const inspection = await inspectRefresh(db, { ...viewer, documentId: target.documentId }, target.revision);
            const latest = await db.reportAutomation.latestBatchInfo({ organizationId: viewer.organizationId, ...target });
            if (latest) view.latest = { id: latest.id, capturedAt: latest.capturedAt.toISOString() };
            view.sources = inspection.sources.map(s => ({ ...s, identities: s.identities.map(({ id, name }) => ({ id, name })) }));
        } catch {
            view.unavailable = true;
        }
    }
    return view;
}

async function deliveryPlan(db: DBService, viewer: Viewer, input: z.infer<typeof form>, signal: AbortSignal) {
    const { shareId, channel, groupApproved, template, formats, target, documentId } = input;
    if (!shareId || !formats.includes('link') || new Set(formats).size !== formats.length || (!acceptsFiles(channel) && formats.some(f => f === 'image' || f === 'pdf')))
        invalidTarget();
    if (input.card && !['feishu', 'wecom'].includes(channel)) invalidTarget();
    const grant = await requireDeliveryGrant(db, viewer.organizationId, shareId);
    const plan: DeliveryPlan = {
        kind: 'delivery',
        shareId,
        revision: grant.revision,
        grantRevision: grant.grantRevision,
        channel,
        formats,
        template,
        groupApproved,
        card: input.card,
        follow: !!grant.grantConfig.follow,
    };
    if (channel === 'inbox') plan.recipientUserId = viewer.userId;
    else {
        if (isDesktopRuntime() || !groupApproved) invalidTarget();
        origin(plan);
        if (channel === 'email') {
            if (process.env.EMAIL_PROVIDER === 'smtp' ? !process.env.SMTP_HOST || !process.env.EMAIL_FROM : !process.env.RESEND_API_KEY)
                throw new DatabaseError('Configure SMTP or Resend before subscribing.', 400);
            plan.recipientEmail = z.string().email().parse(target);
            if (grant.kind !== 'link') {
                const recipient = await db.reportShares.member(viewer.organizationId, plan.recipientEmail);
                if (!recipient) throw shareDenied();
                plan.recipientUserId = recipient.userId;
            }
        } else plan.sealedUrl = await encrypt(target);
    }
    const owner = { ...viewer, documentId };
    await authorizedPublication(db, owner, plan);
    if (plan.sealedUrl) await resolveTarget(webhook(channel, target));
    const batch = plan.follow ? await db.reportAutomation.latestBatch({ ...owner, revision: plan.revision }) : null;
    if (input.action === 'preview') return { preview: await generatePreview(db, owner, plan, batch ?? undefined, signal) };
    return { plan };
}

export async function scheduleCommand(db: DBService, viewer: Viewer, request: unknown, signal: AbortSignal) {
    const input = commands.parse(request);
    const repo = db.reportAutomation;
    const { organizationId, userId, admin } = viewer;
    if (input.action === 'snapshot' || input.action === 'latest') {
        if (input.action === 'snapshot') requireWorkReportStage('P3');
        const { documentId, revision } = input;
        const owner = { userId, organizationId, documentId };
        const inspection = await inspectRefresh(db, owner, revision);
        const key = { ...owner, revision };
        if (input.action === 'latest') {
            const latest = await repo.latestBatch(key);
            if (!latest) throw new DatabaseError('Snapshot expired.', 410);
            return { content: latest.content, capturedAt: latest.capturedAt };
        }
        const bindings = bindSources(inspection, input.bindings);
        const prior = await repo.batch({ ...key, id: 'manual:' + input.requestId });
        if (prior) return { content: prior.content, capturedAt: prior.capturedAt };
        const latest = await repo.latestBatchInfo(key);
        if ((latest?.id ?? null) !== input.previousId) throw new DatabaseError('A newer refresh is available.', 409);
        const content = await collectRefresh(db, owner, { kind: 'refresh', revision, bindings }, signal);
        const saved = await repo.saveManualBatch({ ...key, requestId: input.requestId, previousId: input.previousId, content });
        return { content: saved.content, capturedAt: saved.capturedAt };
    }
    if (disabled() && !['pause', 'cancel', 'read', 'ack', 'batch', 'disable', 'preview'].includes(input.action)) throw new DatabaseError('Background tasks disabled.', 409);
    if (input.action === 'disable') {
        if (!admin) throw shareDenied();
        await repo.disableAccount({ ...viewer, id: input.id });
    } else if ('documentId' in input) {
        requireWorkReportStage(input.shareId ? 'P4' : 'P3');
        const { documentId, serviceId, name, cadence } = input;
        reportSlot(cadence, new Date(), 'next');
        const owner = { ...viewer, documentId };
        let plan: ReportPlan;
        if (input.shareId) {
            if (input.action === 'authorize' || serviceId) throw shareDenied();
            const result = await deliveryPlan(db, viewer, input, signal);
            if (result.preview) return result;
            plan = result.plan;
        } else {
            const revision = input.revision;
            if (!revision || input.action === 'preview' || (serviceId && !admin)) throw shareDenied();
            const inspection = await inspectRefresh(db, owner, revision, serviceId);
            const bindings = inspection.account?.bindings ?? bindSources(inspection, input.bindings);
            if (input.action === 'authorize') {
                if (!admin || serviceId || inspection.scope.projectId) throw shareDenied();
                await repo.createAccount({ organizationId, documentId, revision, name, bindings, createdBy: userId });
                return { ok: true };
            }
            plan = { kind: 'refresh', revision, bindings, serviceId };
            await checkGrant(db, owner, plan);
        }
        if (input.action === 'rebind') {
            if (!input.id || !input.expected) throw shareDenied();
            const job = await repo.get({ ...viewer, id: input.id });
            if (
                job.documentId !== documentId ||
                job.plan.kind !== plan.kind ||
                (job.plan.kind === 'delivery' && job.plan.shareId !== input.shareId) ||
                (job.userId !== userId && !serviceId)
            )
                throw shareDenied();
            await repo.change({ ...viewer, id: job.id, action: 'rebind', expected: new Date(input.expected), plan, cadence });
        } else {
            if ((await repo.list(viewer)).length >= 100) throw new DatabaseError('Too many active schedules.', 429);
            await repo.create({ ...owner, plan, name, cadence });
        }
    } else {
        const { id, action, runId } = input;
        const job = await repo.get({ ...viewer, id });
        const { documentId, plan } = job;
        const owner = { ...viewer, documentId };
        if (action === 'read' || action === 'ack') {
            if (!runId) throw shareDenied();
            if (action === 'read') {
                if (plan.kind !== 'delivery' || plan.channel !== 'inbox' || job.state === 'cancelled') throw shareDenied();
                const run = (await repo.list(viewer)).find(item => item.id === id)?.runs.find(item => item.id === runId && item.state === 'accepted');
                if (!run || run.revision !== plan.revision) throw shareDenied();
                const refresh = run.batchId ? await repo.batch({ ...owner, revision: plan.revision, id: run.batchId }) : null;
                if (plan.follow && !refresh) throw new DatabaseError('Snapshot expired.', 410);
                const message = plan.inbox?.find(item => item.runId === runId);
                if (!message) throw new DatabaseError('Message expired.', 410);
                const publication = await authorizedPublication(db, owner, plan, refresh ?? undefined);
                const files = publication.html && plan.formats.some(f => f === 'image' || f === 'pdf') ? await renderFiles(publication.html, plan.formats) : [];
                const preview = { text: await decrypt(message.sealedText), warning: run.reason ?? undefined, path: publication.path, files };
                await authorizedPublication(db, owner, plan, refresh ?? undefined);
                await repo.acknowledge({ ...viewer, id, runId, read: true });
                return { preview };
            }
            await repo.acknowledge({ ...viewer, id, runId, read: false });
        } else if (action === 'batch') {
            if (plan.kind !== 'refresh' || !job.lastBatch) throw shareDenied();
            await inspectRefresh(db, owner, plan.revision);
            const batch = await repo.batch({ ...owner, revision: plan.revision, id: job.lastBatch });
            if (!batch) throw new DatabaseError('Snapshot expired.', 410);
            return { content: batch.content, capturedAt: batch.capturedAt };
        } else {
            if (action === 'resume' || action === 'run') {
                requireWorkReportStage(plan.kind === 'delivery' ? 'P4' : 'P3');
                if (plan.kind === 'delivery') {
                    await authorizedPublication(db, owner, plan);
                    if (action === 'run' && plan.channel !== 'inbox' && job.lastSuccess && Date.now() - Number(job.lastSuccess) < 60000)
                        throw new DatabaseError('Wait one minute before sending again.', 429);
                } else await checkGrant(db, owner, plan);
            }
            await repo.change({ ...viewer, id, action, expected: new Date(input.expected) });
        }
    }
    return { ok: true };
}

export function manageAutomation(req: NextRequest) {
    return withOrganizationMember(async ({ db, access }) => {
        try {
            if (!access?.permissions.report?.read) throw shareDenied();
            const viewer = {
                organizationId: access.organizationId,
                userId: access.userId,
                admin: ['owner', 'admin'].includes(access.role ?? '') && access.permissions.report.write,
            };
            if (req.method !== 'GET' && req.headers.get('content-type')?.split(';')[0] !== 'application/json') throw shareDenied();
            const target = req.nextUrl.searchParams.has('documentId')
                ? z.object({ documentId, revision: z.coerce.number().int().positive() }).parse(Object.fromEntries(req.nextUrl.searchParams))
                : undefined;
            const data = req.method === 'GET' ? await schedules(db, viewer, target) : await scheduleCommand(db, viewer, await req.json(), req.signal);
            refreshMaintenance('reports');
            return Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
        } catch (error) {
            if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
            if (error instanceof SyntaxError || error instanceof RangeError || error instanceof z.ZodError)
                return Response.json({ error: 'Check schedule, time zone and recipient.' }, { status: 400 });
            return Response.json({ error: 'Schedule unavailable. Check the connection, delivery and rendering settings.' }, { status: 500 });
        }
    })(req);
}
