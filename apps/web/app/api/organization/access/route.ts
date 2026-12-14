import type { NextRequest } from 'next/server';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { getDBService } from '@dory/database';
import { readAccessTicket, issueAccessTicket } from '@/lib/server/authz/desktop-access-ticket';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { ErrorCodes } from '@dory/shared/errors';
import { ResponseUtil } from '@/lib/result';
import { NextResponse } from 'next/server';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';

export const runtime = 'nodejs';

const sessionAccess = withUserHandler(async ({ req, session, userId }) => {
    const locale = await getApiLocale();
    const requestedTeamId = req.nextUrl.searchParams.get('organizationId');
    const organizationId = requestedTeamId ?? resolveCurrentOrganizationId(session);

    if (!organizationId) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.INVALID_PARAMS,
                message: translateApi('Api.Errors.MissingOrganizationContext', undefined, locale),
            }),
            { status: 400 },
        );
    }

    const access = await resolveOrganizationAccess(organizationId, userId);
    if (!access?.isMember) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.FORBIDDEN,
                message: translateApi('Api.Errors.Unauthorized', undefined, locale),
            }),
            { status: 403 },
        );
    }

    const ticket =
        !isDesktopRuntime() && req.headers.get('x-dory-request-access-ticket') === '1' && session?.session?.id && resolveCurrentOrganizationId(session) === access.organizationId
            ? issueAccessTicket(session.session.id, access.organizationId)
            : undefined;
    return NextResponse.json(ResponseUtil.success({ access, ticket }), { headers: { 'Cache-Control': 'no-store' } });
});

export async function GET(req: NextRequest) {
    const ticket = req.headers.get('x-dory-access-ticket');
    if (!ticket) return sessionAccess(req);
    if (isDesktopRuntime()) return new Response(null, { status: 403 });
    const identity = readAccessTicket(ticket);
    const access = identity && (await (await getDBService()).organizations.resolveSessionAccess(identity.sessionId, identity.organizationId));
    if (!access) return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    return NextResponse.json(ResponseUtil.success({ access }), { headers: { 'Cache-Control': 'no-store' } });
}
