import { NextResponse } from 'next/server';

import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { canManageResultSetStorage } from '@/lib/server/authz/result-set-storage';

export const runtime = 'nodejs';

export const POST = withOrganizationPermission(canManageResultSetStorage, async ({ db, organizationId }) => {
    return NextResponse.json(await db.resultSets.cleanupWorkspaceStorage({ organizationId }));
});
