import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

const headers = { 'Cache-Control': 'private, no-store' };

export const GET = withOrganizationPermission('report.read', async ({ req, db, userId, organizationId, access }) => {
    if (!access || req.headers.get('x-dory-organization-id') !== organizationId) return new Response(null, { status: 403, headers });
    try {
        const summary = await db.workDocuments.metrics.summary({ userId, organizationId }, !!access.permissions.work?.read);
        return Response.json(summary, { headers });
    } catch {
        return new Response(null, { status: 503, headers });
    }
});
