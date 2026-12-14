import { isDesktopRuntime } from '@dory/shared/runtime';
import { includesSources } from '@dory/shared/types/source-scope';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { X_CONNECTION_ID_KEY } from '@/app/config/app';
import { ErrorCodes } from '@dory/shared/errors';
import { ResponseUtil } from '@/lib/result';
import { NextRequest, NextResponse } from 'next/server';
import { BaseConnection } from '@dory/drivers/core';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getOrCreateConnectionPool } from '../connection/connection-service';
import { translate } from '@dory/i18n/translate';
import { Locale, routing } from '@dory/i18n/routing';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';

type EnsureConnectionOptions = {
    level?: 'read' | 'write';
    locale?: Locale;
    messages?: {
        missingConnectionId?: string;
        missingTeamId?: string;
        connectionNotFound?: string;
    };
    organizationId?: string;
    allowQueryConnectionId?: boolean;
};

function resolveLocale(req: NextRequest, explicitLocale?: Locale): Locale {
    if (explicitLocale && routing.locales.includes(explicitLocale)) {
        return explicitLocale;
    }
    const cookieLocale = req.cookies.get('locale')?.value as Locale | undefined;
    if (cookieLocale && routing.locales.includes(cookieLocale)) {
        return cookieLocale;
    }
    return routing.defaultLocale;
}

export async function ensureConnection(req: NextRequest, options?: EnsureConnectionOptions): Promise<BaseConnection | { response: NextResponse }> {
    const locale = resolveLocale(req, options?.locale);
    const connectionId =
        req.headers.get(X_CONNECTION_ID_KEY) ??
        req.headers.get(X_CONNECTION_ID_KEY.toLowerCase()) ??
        (options?.allowQueryConnectionId ? req.nextUrl.searchParams.get('connectionId') : null);

    if (!connectionId) {
        return {
            response: NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.INVALID_PARAMS,
                    message: options?.messages?.missingConnectionId ?? translate(locale, 'Utils.EnsureConnection.MissingConnectionId'),
                }),
                { status: 400 },
            ),
        };
    }

    const session = await getSessionFromRequest(req);
    const organizationId = options?.organizationId ?? resolveCurrentOrganizationId(session);
    if (!organizationId) {
        return {
            response: NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.UNAUTHORIZED,
                    message: options?.messages?.missingTeamId ?? translate(locale, 'Api.Errors.MissingOrganizationContext'),
                }),
                { status: 401 },
            ),
        };
    }

    if (!isDesktopRuntime()) {
        const access = session?.user?.id && (await resolveOrganizationAccess(organizationId, session.user.id));
        if (!access || !includesSources(access.sourceScope, [connectionId], options?.level)) {
            return { response: NextResponse.json(ResponseUtil.error({ code: ErrorCodes.FORBIDDEN, message: 'Data source access denied.' }), { status: 403 }) };
        }
    }
    const poolEntry = await getOrCreateConnectionPool(organizationId, connectionId);
    if (!poolEntry) {
        return {
            response: NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.NOT_FOUND,
                    message: options?.messages?.connectionNotFound ?? translate(locale, 'Utils.EnsureConnection.ConnectionNotFound'),
                }),
                { status: 404 },
            ),
        };
    }

    const connection = poolEntry.instance;

    return connection;
}
