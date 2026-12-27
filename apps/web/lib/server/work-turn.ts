import { requireWorkReportStage, workReportStageEnabled } from '@/lib/server/work-report-rollout';
import type { DBService } from '@dory/database';
import type { WorkBranchSource, WorkTurnStatus } from '@dory/shared/types/work-turn';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

type Owner = { organizationId: string; userId: string; sessionId: string; requestId: string };

export class WorkTurn {
    private claimed?: Owner & { db: DBService };
    private heartbeat?: ReturnType<typeof setInterval>;
    private enabled = false;
    steering?: { id: string; text: string };

    async begin(
        db: DBService,
        owner: Owner,
        input: { messageId: string; queued: boolean; queuedText?: string; regenerate?: boolean; origin?: WorkBranchSource; projectId?: string | null },
    ) {
        if (!input.messageId || input.messageId.length > 512) throw new DatabaseError('Invalid Work message.', 400);
        if (input.queued || input.regenerate || input.origin) requireWorkReportStage('P2');
        await db.chat.turns.begin({ ...owner, ...input });
        this.claimed = { ...owner, db };
        this.heartbeat = setInterval(() => void db.chat.turns.heartbeat(owner).catch(() => {}), 30_000);
        this.heartbeat.unref?.();
        if (input.queued) {
            const { organizationId, userId, sessionId } = owner;
            await db.workDocuments.metrics.accepted({ organizationId, userId, sessionId, messageId: input.messageId });
        }
    }

    async enableSteering() {
        const ctx = this.claimed;
        if (!ctx || !workReportStageEnabled('P2')) return;
        this.enabled = await ctx.db.chat.turns.heartbeat(ctx, true);
    }

    /** Only invoked between model steps, after the previous read-only tools have settled. */
    async checkpoint() {
        const ctx = this.claimed;
        if (!ctx || !this.enabled || this.steering || !workReportStageEnabled('P2')) return undefined;
        this.steering = (await ctx.db.chat.turns.consumeSteer(ctx)) ?? undefined;
        if (this.steering) {
            const { organizationId, userId, sessionId } = ctx;
            await ctx.db.workDocuments.metrics.accepted({ organizationId, userId, sessionId, messageId: this.steering.id });
        }
        return this.steering?.text;
    }

    async finish(status: Exclude<WorkTurnStatus, 'running'>, responseId?: string) {
        const ctx = this.claimed;
        if (!ctx) return;
        this.claimed = undefined;
        clearInterval(this.heartbeat);
        await ctx.db.chat.turns.finish({ ...ctx, status, responseId });
    }
}
