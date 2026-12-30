import type { NextRequest } from 'next/server';
import { previewHttp } from '@/lib/server/report-sharing/source';

async function handle(req: NextRequest, context: { params: Promise<{ documentId: string }> }) {
    return previewHttp(req, (await context.params).documentId);
}

export { handle as POST };
