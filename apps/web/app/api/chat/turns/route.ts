import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { z } from 'zod';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const id = z.string().min(1).max(512);
const action = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('status'), sessionId: id, messageId: id.optional() }),
    z.strictObject({ action: z.literal('steer'), sessionId: id, requestId: id, id: z.string().uuid(), text: z.string().trim().min(1).max(12000).nullable() }),
    z.strictObject({ action: z.literal('acknowledge'), sessionId: id, requestId: id }),
]);

export const POST = withOrganizationPermission('work.write', async ({ db, req, userId, organizationId }) => {
    if (req.headers.get('x-dory-organization-id') !== organizationId) return new Response(null, { status: 403 });
    const parsed = action.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return new Response(null, { status: 400 });
    const input = { ...parsed.data, organizationId, userId };
    try {
        if (input.action === 'steer' && input.text !== null) requireWorkReportStage('P2');
        const turn =
            input.action === 'status'
                ? await db.chat.turns.state(input)
                : input.action === 'steer'
                  ? await db.chat.turns.requestSteer(input)
                  : await db.chat.turns.acknowledge(input);
        return Response.json({ turn });
    } catch (error) {
        if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
        throw error;
    }
});
