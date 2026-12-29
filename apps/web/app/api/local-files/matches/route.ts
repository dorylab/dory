import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ResponseUtil } from '@/lib/result';
import { handleApiError } from '@/app/api/utils/handle-error';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { matchingLocalFiles } from '@/lib/local-files/service';

export const runtime = 'nodejs';
export const POST = withOrganizationPermission('imports.run', async ({ req, db, userId, organizationId }) => {
    try {
        const { filePath } = z.object({ filePath: z.string().trim().min(1) }).parse(await req.json());
        return NextResponse.json(ResponseUtil.success(await matchingLocalFiles({ db, userId, organizationId }, filePath)));
    } catch (error) {
        return handleApiError(error);
    }
});
