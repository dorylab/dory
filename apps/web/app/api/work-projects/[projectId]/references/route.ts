import type { NextRequest } from 'next/server';
import { workProjectHttp } from '@/lib/server/work-projects';

export async function POST(req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
    return workProjectHttp((await params).projectId)(req);
}
