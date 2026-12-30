import type { NextRequest } from 'next/server';
import { sentHttp } from '@/lib/server/report-sharing/hosting';

async function handle(req: NextRequest, context: { params: Promise<{ shareId: string }> }) {
    return sentHttp(req, (await context.params).shareId);
}

export { handle as PATCH, handle as DELETE };
