import { z } from 'zod';

import { canReadWork } from '@/lib/server/authz';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const receipt = z.strictObject({ sessionId: z.string().min(1).max(512), requestId: z.string().min(1).max(512) });

export const PATCH = withOrganizationPermission(canReadWork, async ({ req, db, userId, organizationId }) => {
    const input = receipt.safeParse(await req.json().catch(() => null));
    if (!input.success) return Response.json({ error: 'Invalid read receipt.' }, { status: 400 });
    await db.works.markChatTurnRead({ organizationId, userId, ...input.data });
    return Response.json({ ok: true });
});
