import type { NextRequest } from 'next/server';
import { operationHttp } from '@/lib/server/report-sharing/hosting';

async function handle(req: NextRequest, context: { params: Promise<{ operationId: string }> }) {
    return operationHttp(req, (await context.params).operationId);
}

export { handle as PUT, handle as DELETE, handle as GET };
