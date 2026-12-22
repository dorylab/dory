import { z } from 'zod';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const GET = withOrganizationPermission('aiSettings.manage', async ({ db, organizationId }) => Response.json(await db.chat.writes.policy(organizationId)));
export const PATCH = withOrganizationPermission('aiSettings.manage', async ({ req, db, organizationId }) => {
    const body = z.strictObject({ writable: z.boolean(), allowFull: z.boolean(), organizationId: z.string() }).safeParse(await req.json());
    if (!body.success || body.data.organizationId !== organizationId) return new Response(null, { status: 400 });
    return Response.json(await db.chat.writes.setPolicy(organizationId, body.data));
});
