import { ensureConnection } from '@/lib/server/ensure-connection';
import { NextRequest, NextResponse } from 'next/server';
import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import type { BaseConnection } from '@dory/drivers/core';
import type { ClickhousePrivilegesImpl } from '@dory/drivers/database/clickhouse/privileges';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';

const ERROR_MESSAGE_KEYS = {
    missingConnection: 'Api.Privileges.Errors.MissingConnectionId',
    notClickhouse: 'Api.Privileges.Errors.NotClickhouse',
    fallback: 'Api.Privileges.Errors.Fallback',
    notFound: 'Api.Privileges.Errors.ConnectionUnavailable',
    userNotFound: 'Api.Privileges.Errors.UserNotFound',
    roleNotFound: 'Api.Privileges.Errors.RoleNotFound',
};

export type ResolvedPrivilegesConnection = {
    instance: BaseConnection;
    privileges: ClickhousePrivilegesImpl;
};

export async function resolvePrivilegesConnection(
    req: NextRequest,
    options?: { organizationId?: string },
): Promise<{ response?: NextResponse; resolved?: ResolvedPrivilegesConnection }> {
    const locale = await getApiLocale();
    const instance = await ensureConnection(req, {
        organizationId: options?.organizationId,
        level: req.method === 'GET' ? 'read' : 'write',
        allowQueryConnectionId: true,
        locale,
        messages: {
            missingConnectionId: translateApi(ERROR_MESSAGE_KEYS.missingConnection, undefined, locale),
            connectionNotFound: translateApi(ERROR_MESSAGE_KEYS.notFound, undefined, locale),
        },
    });
    if ('response' in instance) return { response: instance.response };
    const privileges = instance.capabilities.privileges as ClickhousePrivilegesImpl | undefined;
    if (!privileges || instance.config.type !== 'clickhouse') {
        return {
            response: NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.BAD_REQUEST,
                    message: translateApi(ERROR_MESSAGE_KEYS.notClickhouse, undefined, locale),
                }),
                { status: 400 },
            ),
        };
    }

    return {
        resolved: {
            instance,
            privileges,
        },
    };
}

export async function handlePrivilegesError(error: unknown, fallbackMessage?: string, status = 500): Promise<NextResponse> {
    const locale = await getApiLocale();
    if (error instanceof Error) {
        if (error.message === 'USER_NOT_FOUND') {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.NOT_FOUND,
                    message: translateApi(ERROR_MESSAGE_KEYS.userNotFound, undefined, locale),
                }),
                { status: 404 },
            );
        }
        if (error.message === 'ROLE_NOT_FOUND') {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.NOT_FOUND,
                    message: translateApi(ERROR_MESSAGE_KEYS.roleNotFound, undefined, locale),
                }),
                { status: 404 },
            );
        }
    }

    console.error('[privileges] unexpected error', error);
    return NextResponse.json(
        ResponseUtil.error({
            code: ErrorCodes.ERROR,
            message: error?.toString() || fallbackMessage || translateApi(ERROR_MESSAGE_KEYS.fallback, undefined, locale),
        }),
        { status },
    );
}
