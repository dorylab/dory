import { z } from 'zod';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { analysisScopeSchema } from '@/lib/work-documents/schema';
import { writeChoice, writeAccess, writeStatus } from '@/lib/server/work-write-access';
import { decideWrite } from '@/lib/server/work-writes';
import { decideWorkAction } from '@/lib/server/work-action-approval';

const bodySchema = z.discriminatedUnion('action', [
    z.strictObject({
        action: z.literal('status'),
        sessionId: z.string(),
        scope: analysisScopeSchema.safeExtend({ projectId: z.string().optional(), projectRevision: z.number().int().optional() }),
    }),
    z.strictObject({ action: z.literal('mode'), sessionId: z.string().min(1), choice: writeChoice, revision: z.string().optional() }),
    z.strictObject({ action: z.literal('decide'), sessionId: z.string().min(1), id: z.string().min(1), approve: z.boolean() }),
    z.strictObject({ action: z.literal('decideAction'), sessionId: z.string().min(1), id: z.string().min(1), approve: z.boolean() }),
]);
export const POST = withOrganizationPermission('work.write', async ({ db, req, organizationId, userId }) => {
    if (req.headers.get('x-dory-organization-id') !== organizationId) return new Response(null, { status: 403 });
    const parsed = bodySchema.safeParse(await req.json());
    if (!parsed.success) return new Response(null, { status: 400 });
    const body = parsed.data;
    const ctx = { db, req, organizationId, userId, sessionId: body.sessionId };
    try {
        if (body.action === 'decide') await decideWrite(ctx, body.id, body.approve);
        if (body.action === 'decideAction') await decideWorkAction(ctx, body.id, body.approve);
        if (body.action === 'mode') await writeAccess(ctx, { choice: body.choice, expectedRevision: body.revision });
        return Response.json(await writeStatus(ctx, body.action === 'status' ? body.scope : undefined));
    } catch {
        return new Response(null, { status: 409 });
    }
});
