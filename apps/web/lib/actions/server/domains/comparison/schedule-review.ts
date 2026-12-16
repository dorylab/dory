import type { ActionContext } from '@dory/actions';
import type { ComparisonRun } from '@dory/database/postgres/schemas';

import { isDesktopRuntime } from '@dory/shared/runtime';
import { desktopGuestAuthorization } from '@/lib/ai/desktop-guest';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { reviewSchemaComparison } from '@/lib/comparison/ai-review';

import type { WebActionServices } from '../../types';

export function scheduleComparisonAiReview(ctx: ActionContext<WebActionServices>, run: ComparisonRun | null) {
    if (!run || run.status !== 'success' || run.aiReviewStatus !== 'pending') return;
    ctx.services.defer?.(async () => {
        // Leave the review pending until the guest actively consents, so a
        // background comparison does not claim the run or record a failure.
        const base = isDesktopRuntime() && getCloudApiBaseUrl();
        if (base && ctx.services.req) {
            try {
                await desktopGuestAuthorization(ctx.services.req, base);
            } catch {
                return;
            }
        }
        await reviewSchemaComparison({
            db: ctx.services.db,
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            comparisonId: run.comparisonId,
            runId: run.id,
            locale: ctx.locale,
            req: ctx.services.req,
        }).catch(() => undefined);
    });
}
