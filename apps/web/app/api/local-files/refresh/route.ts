import { NextResponse } from 'next/server';

import { ResponseUtil } from '@/lib/result';
import { handleApiError } from '@/app/api/utils/handle-error';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { refreshLocalFilesDataset } from '@/lib/local-files/service';

export const runtime = 'nodejs';

export const POST = withOrganizationPermission('imports.run', async ({ req, db, userId, organizationId }) => {
    try {
        const payload = await req.json();
        const result = await refreshLocalFilesDataset({ db, userId, organizationId }, payload);
        return NextResponse.json(ResponseUtil.success(result));
    } catch (err: any) {
        return handleApiError(err);
    }
});
