import { workReportStageEnabled } from '@/lib/server/work-report-rollout';
import { z } from 'zod';

import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const search = z.strictObject({ term: z.string().trim().min(1).max(160), projectId: z.string().trim().min(1).max(160).optional() });
export const POST = withOrganizationPermission('work.read', async ({ db, req, organizationId, userId, access }) => {
    if (req.headers.get('x-dory-organization-id') !== organizationId || !access) return new Response(null, { status: 403 });
    if (!workReportStageEnabled('P2')) return Response.json({ rows: [] }, { headers: { 'Cache-Control': 'private, no-store' } });
    const input = search.safeParse(await req.json().catch(() => null));
    if (!input.success) return new Response(null, { status: 400 });
    const p = access.permissions;
    const rows =
        p.connection?.read && p.data?.read
            ? await db.chat.searchHistory({ organizationId, userId, ...input.data, allowedSources: access.sourceScope?.read ?? null, includeSql: !!p.sql?.read })
            : [];
    return Response.json({ rows }, { headers: { 'Cache-Control': 'private, no-store' } });
});
