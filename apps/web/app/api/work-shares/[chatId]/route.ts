import type { NextRequest } from 'next/server';
import { workSharesHttp } from '@/lib/server/work-shares';

async function handle(req: NextRequest, context: { params: Promise<{ chatId: string }> }) {
    return workSharesHttp(req, (await context.params).chatId);
}

export { handle as GET, handle as POST, handle as DELETE };
