import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveAiAvailability } from '@/lib/server/ai-availability';

export const runtime = 'nodejs';

export const GET = withOrganizationMember(async ({ req, db, organizationId, access, session }) => {
    const purpose = req.nextUrl.searchParams.get('purpose') ?? 'default';
    if (purpose !== 'default' && purpose !== 'workspace-analysis' && purpose !== 'work') {
        return Response.json({ error: 'Invalid AI purpose.' }, { status: 400 });
    }
    const availability = await resolveAiAvailability({ req, db, organizationId, access, anonymous: isAnonymousUser(session?.user), purpose });
    return Response.json(availability, { headers: { 'Cache-Control': 'private, no-store' } });
});
