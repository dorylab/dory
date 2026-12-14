import { NextResponse } from 'next/server';

import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const runtime = 'nodejs';

export const POST = withOrganizationPermission('organization.update', async ({ db, organizationId }) => {
    return NextResponse.json(await db.resultSets.cleanupWorkspaceStorage({ organizationId }));
});
