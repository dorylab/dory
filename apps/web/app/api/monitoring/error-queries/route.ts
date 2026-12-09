import { NextResponse } from 'next/server';
import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import { parseFiltersFromPayload, parsePaginationFromPayload } from '../_utils';
import { ensureConnection } from '@/lib/server/ensure-connection';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const POST = withOrganizationPermission('monitoring.read', async ({ req, organizationId }) => {
    const locale = await getApiLocale();
    const t = (key: string, values?: Record<string, unknown>) => translateApi(key, values, locale);
    const connection = await ensureConnection(req, { organizationId });
    if ('response' in connection) {
        return connection.response;
    }
    const insights = connection.capabilities.queryInsights;

    const payload = await req.json().catch(() => ({}));
    const filtersResult = await parseFiltersFromPayload(payload);
    if ('response' in filtersResult) {
        return filtersResult.response;
    }

    const pagination = parsePaginationFromPayload(payload);

    try {
        if (!insights) {
            throw new Error(t('Api.Monitoring.Errors.QueryFailed'));
        }
        const { rows, total } = await insights.errorQueries(filtersResult.filters, pagination);
        return NextResponse.json(
            ResponseUtil.success({
                rows,
                total,
            }),
        );
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : t('Api.Monitoring.Errors.QueryFailed');
        const cause = error instanceof Error ? error : undefined;
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.DATABASE_ERROR,
                message,
                error: cause,
            }),
            { status: 500 },
        );
    }
});
