import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';

import { canReadWork } from '@/lib/server/authz';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const pin = z.strictObject({ kind: z.enum(['project', 'work']), id: z.string().min(1).max(512), pinned: z.boolean() });

export const PATCH = withOrganizationPermission('work.write', async ({ req, db, userId, organizationId, access }) => {
    if (!canReadWork(access)) return Response.json({ error: 'Forbidden.' }, { status: 403 });
    const input = pin.safeParse(await req.json().catch(() => null));
    if (!input.success) return Response.json({ error: 'Invalid pin.' }, { status: 400 });
    const { kind, id, pinned } = input.data;
    try {
        if (kind === 'project') await db.workProjects.setPinned({ organizationId, userId, projectId: id, pinned });
        else await db.chat.setWorkPinned({ organizationId, userId, sessionId: id, pinned });
        return Response.json({ ok: true });
    } catch (error) {
        if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
        throw error;
    }
});
