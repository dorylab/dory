import type { NextRequest } from 'next/server';

import { manageReportShares } from '@/lib/server/report-shares';

async function handle(req: NextRequest, context: { params: Promise<{ documentId: string }> }) {
    return manageReportShares(req, (await context.params).documentId);
}

export { handle as DELETE, handle as GET, handle as POST, handle as PATCH };
