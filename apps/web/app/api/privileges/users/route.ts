import { NextResponse } from 'next/server';
import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import { resolvePrivilegesConnection, handlePrivilegesError } from '../_utils';
import type { CreateUserPayload } from '@dory/shared/types/privileges';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const GET = withOrganizationPermission('databaseAccounts.manage', async ({ req, organizationId }) => {
    const locale = await getApiLocale();
    const resolved = await resolvePrivilegesConnection(req, { organizationId });
    if (resolved.response) return resolved.response;
    try {
        const users = await resolved.resolved!.privileges.listClickHouseUsers();
        return NextResponse.json(ResponseUtil.success(users));
    } catch (error) {
        console.error('Error listing ClickHouse users:', error);
        return handlePrivilegesError(error, translateApi('Api.Privileges.Users.ListFailed', undefined, locale));
    }
});

export const POST = withOrganizationPermission('databaseAccounts.manage', async ({ req, organizationId }) => {
    const locale = await getApiLocale();
    const resolved = await resolvePrivilegesConnection(req, { organizationId });
    if (resolved.response) return resolved.response;
    let payload: CreateUserPayload;
    try {
        payload = (await req.json()) as CreateUserPayload;
    } catch {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi('Api.Errors.BodyParseFailed', undefined, locale),
            }),
            { status: 400 },
        );
    }

    if (!payload?.name) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.INVALID_PARAMS,
                message: translateApi('Api.Privileges.Users.NameRequired', undefined, locale),
            }),
            { status: 400 },
        );
    }

    try {
        await resolved.resolved!.privileges.createClickHouseUser(payload);
        return NextResponse.json(ResponseUtil.success());
    } catch (error) {
        return handlePrivilegesError(error, translateApi('Api.Privileges.Users.CreateFailed', undefined, locale));
    }
});
