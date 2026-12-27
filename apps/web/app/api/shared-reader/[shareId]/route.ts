import type { NextRequest } from 'next/server';
import { sharedReaderHttp } from '@/lib/server/shared-reader';
async function handle(req: NextRequest, ctx: { params: Promise<{ shareId: string }> }) {
    return sharedReaderHttp(req, (await ctx.params).shareId);
}
export { handle as GET, handle as POST };
