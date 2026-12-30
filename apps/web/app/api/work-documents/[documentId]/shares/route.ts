import type { NextRequest } from 'next/server';

import { snapshotHttp } from '@/lib/server/report-sharing/source';
import { manageReportShares } from '@/lib/server/report-shares';

async function handle(req: NextRequest, context: { params: Promise<{ documentId: string }> }) {
    if (req.nextUrl.searchParams.get('snapshots') === '1') return snapshotHttp(req, (await context.params).documentId);
    return manageReportShares(req, (await context.params).documentId);
}

export { handle as DELETE, handle as GET, handle as POST, handle as PATCH };
