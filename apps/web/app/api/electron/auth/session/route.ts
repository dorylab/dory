import type { NextRequest } from 'next/server';
import { refreshDesktopWorkspace } from '@/lib/server/desktop-workspace-session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: NextRequest) {
    return refreshDesktopWorkspace(req);
}
