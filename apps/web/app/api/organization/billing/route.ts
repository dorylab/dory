import { NextRequest, NextResponse } from 'next/server';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { resolveDesktopBillingTarget } from '@/lib/billing/desktop-target';
import { getOrganizationBillingStatus } from '@/lib/billing/server';
import { canManageOrganizationBilling } from '@/lib/billing/authz';
import { proxyCloudRequest, shouldProxyCloudRequest } from '@/lib/auth/auth-proxy';
import { ErrorCodes } from '@dory/shared/errors';
import { ResponseUtil } from '@/lib/result';
import { resolveOrganizationAccess } from '@/lib/server/authz';

export const runtime = 'nodejs';

const handleGet = withUserHandler(async ({ req, userId }) => {
    const locale = await getApiLocale();
    const organizationId = req.nextUrl.searchParams.get('organizationId');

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

    const billingStatus = await getOrganizationBillingStatus(organizationId, canManageOrganizationBilling(access.role));

    return NextResponse.json(
        ResponseUtil.success({
            billingStatus,
        }),
    );
});

export async function GET(req: NextRequest) {
    if (shouldProxyCloudRequest()) {
        // Sidebar badges query the local workspace ID. Explicit cloud team IDs pass through unchanged.
        const snapshot = boundDesktopSnapshot(req.headers);
        const id = req.nextUrl.searchParams.get('organizationId');
        if (id && id === snapshot?.localWorkspace?.id) {
            const target = resolveDesktopBillingTarget(snapshot, id);
            if (!target) return new Response(null, { status: 403 });
            const url = new URL(req.url);
            url.searchParams.set('organizationId', target.id);
            return proxyCloudRequest(new Request(url, { headers: req.headers, signal: req.signal }));
        }
        return proxyCloudRequest(req);
    }

    return handleGet(req);
}
