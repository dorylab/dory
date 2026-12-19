import type { NextRequest } from 'next/server';
import { workProjectHttp } from '@/lib/server/work-projects';

async function project(req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
    return workProjectHttp((await params).projectId)(req);
}

export { project as GET, project as PATCH, project as DELETE };
