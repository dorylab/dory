import type { NextRequest } from 'next/server';

import { getSessionFromRequest } from '@/lib/auth/session';
import { readReportShare } from '@/lib/server/report-shares';

async function read(req: NextRequest, context: { params: Promise<{ token: string }> }) {
    return readReportShare(req, (await context.params).token, async () => (await getSessionFromRequest(req))?.user.id);
}

export { read as GET, read as POST };
