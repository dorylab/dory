import { reportJobEnabled, reportJobMode } from '@/lib/server/work-report-rollout';
import type { DBService } from '@dory/database';
import { encrypt } from '@dory/shared/utils/crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

import { authorizedPublication, generatePreview } from './delivery';
import { collectRefresh } from './refresh';
import { prepareTransport } from './transport';

type Claim = NonNullable<Awaited<ReturnType<DBService['reportAutomation']['claim']>>>;
export async function executeClaim(db: DBService, c: Claim, transport = prepareTransport) {
    const repo = db.reportAutomation;
    const { job, run } = c;
    const { plan, organizationId, documentId, userId } = job;
    if (!reportJobEnabled(plan.kind)) return;
    const owner = { organizationId, userId, documentId };
    let sending = false;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)]);
    const pulse = setInterval(() => {
        void repo
            .pulse(c)
            .then(ok => {
                if (!ok) controller.abort();
            })
            .catch(() => controller.abort());
    }, 20000);
    pulse.unref?.();
    try {
        if (plan.kind === 'refresh') {
            const content = await collectRefresh(db, owner, plan, signal);
            if (!reportJobEnabled('refresh')) return;
            await repo.finish(c, { state: 'accepted', revision: plan.revision, content });
            return;
        }
        const key = { organizationId, documentId, revision: plan.revision };
        const batch = plan.follow ? await repo.latestBatch(key) : null;
        await authorizedPublication(db, owner, plan, batch ?? undefined);
        if (plan.follow && (!batch || batch.id === job.lastBatch || !(await repo.readyForDelivery(key, batch.capturedAt, new Date())))) {
            await repo.finish(c, { state: 'skipped', reason: 'unchanged' });
            return;
        }
        const preview = await generatePreview(db, owner, plan, batch ?? undefined, signal);
        const send = await transport({ plan, preview, id: run.id, revision: plan.revision, capturedAt: batch?.capturedAt, signal });
        if (batch && ((await repo.latestBatch(key))?.id !== batch.id || !(await repo.readyForDelivery(key, batch.capturedAt, new Date())))) {
            await repo.finish(c, { state: 'skipped', reason: 'superseded' });
            return;
        }
        await authorizedPublication(db, owner, plan, batch ?? undefined);
        signal.throwIfAborted();
        if (!reportJobEnabled('delivery')) return;
        if (plan.channel !== 'inbox') {
            await repo.markSending(c);
            sending = true;
        }
        const state = await send();
        await repo.finish(c, {
            state,
            sealedText: plan.channel === 'inbox' ? await encrypt(preview.text) : undefined,
            reason: state === 'accepted' ? preview.warning : state === 'unknown' ? 'unknown' : 'delivery',
            pause: state !== 'accepted',
            batchId: batch?.id,
            revision: plan.revision,
        });
    } catch (error) {
        const code = error instanceof DatabaseError ? error.code : 0;
        const reason = sending
            ? 'unknown'
            : code === 403 || code === 404
              ? 'access'
              : code === 409
                ? 'version'
                : signal.aborted
                  ? 'timeout'
                  : plan.kind === 'delivery'
                    ? 'configuration'
                    : 'source';
        // Never persist a driver, URL or provider error containing credentials or result rows.
        if (await repo.pulse(c)) await repo.finish(c, { state: sending ? 'unknown' : 'failed', pause: true, reason });
    } finally {
        clearInterval(pulse);
    }
}

export async function processSchedules(db: DBService) {
    for (let i = 0; i < 12; i++) {
        const mode = reportJobMode();
        if (mode === 'none') return;
        const claim = await db.reportAutomation.claim(new Date(), mode);
        if (!claim) break;
        await executeClaim(db, claim);
    }
}
