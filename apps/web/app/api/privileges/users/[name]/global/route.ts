import { NextRequest, NextResponse } from 'next/server';

import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import { resolvePrivilegesConnection, handlePrivilegesError } from '../../../_utils';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

type GlobalPrivilegePayload = {
    privileges: string[];
};

async function parsePayload(req: NextRequest): Promise<GlobalPrivilegePayload | null> {
    try {
        const body = (await req.json()) as GlobalPrivilegePayload;
        if (!body || !Array.isArray(body.privileges)) {
            return null;
        }
        return body;
    } catch {
        return null;
    }
}

export async function POST(req: NextRequest, context: { params: Promise<{ name: string }> }) {
    const locale = await getApiLocale();
    return withOrganizationPermission('databaseAccounts.manage', async ({ req, organizationId }) => {
        const resolved = await resolvePrivilegesConnection(req, { organizationId });
        if (resolved.response) return resolved.response;
        const params = await context.params;
        const payload = await parsePayload(req);

        if (!payload) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.VALIDATION_ERROR,
                    message: translateApi('Api.Errors.BodyParseFailed', undefined, locale),
                }),
                { status: 400 },
            );
        }

        try {
            await resolved.resolved!.privileges.grantUserGlobalPrivileges({
                name: params.name,
                privileges: payload.privileges,
            });
            return NextResponse.json(ResponseUtil.success());
        } catch (error) {
            return handlePrivilegesError(error, translateApi('Api.Privileges.Users.GrantGlobalFailed', undefined, locale));
        }
    })(req);
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ name: string }> }) {
    const locale = await getApiLocale();
    return withOrganizationPermission('databaseAccounts.manage', async ({ req, organizationId }) => {
        const resolved = await resolvePrivilegesConnection(req, { organizationId });
        if (resolved.response) return resolved.response;
        const params = await context.params;
        const payload = await parsePayload(req);

        if (!payload) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.VALIDATION_ERROR,
                    message: translateApi('Api.Errors.BodyParseFailed', undefined, locale),
                }),
                { status: 400 },
            );
        }

        try {
            await resolved.resolved!.privileges.revokeUserGlobalPrivileges({
                name: params.name,
                privileges: payload.privileges,
            });
            return NextResponse.json(ResponseUtil.success());
        } catch (error) {
            return handlePrivilegesError(error, translateApi('Api.Privileges.Users.RevokeGlobalFailed', undefined, locale));
        }
    })(req);
}
