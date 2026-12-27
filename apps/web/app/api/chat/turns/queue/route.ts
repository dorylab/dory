import { requireQueueEdit, workReportStageEnabled } from '@/lib/server/work-report-rollout';
import { z } from 'zod';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const input = z.strictObject({
    sessionId: z.string().min(1).max(512),
    save: z
        .strictObject({
            revision: z.number().int().nonnegative(),
            drafts: z.array(z.strictObject({ id: z.string().uuid(), text: z.string().trim().min(1).max(64000) })).max(100),
        })
        .optional(),
});

export const POST = withOrganizationPermission('work.write', async ({ db, req, userId, organizationId }) => {
    if (req.headers.get('x-dory-organization-id') !== organizationId) return new Response(null, { status: 403 });
    const parsed = input.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return new Response(null, { status: 400 });
    const owner = { organizationId, userId, sessionId: parsed.data.sessionId };
    try {
        if (parsed.data.save && !workReportStageEnabled('P2')) requireQueueEdit(await db.chat.turns.queue(owner), parsed.data.save);
        const result = parsed.data.save ? await db.chat.turns.saveQueue(owner, parsed.data.save) : await db.chat.turns.queue(owner);
        return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
        throw error;
    }
});
