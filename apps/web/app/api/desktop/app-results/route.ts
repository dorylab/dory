import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { resultFileSchema } from '@getdory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import { readRequest } from '@/lib/server/apps/api';
import { saveResultFile } from '@/lib/server/apps/save-result-file';
import { resolveOrganizationAccess } from '@/lib/server/authz';

export const runtime = 'nodejs';
const request = z.strictObject({ destination: z.string().max(4096), input: resultFileSchema });

export async function POST(req: NextRequest) {
    const secret = process.env.DORY_LOCAL_RUNTIME_SECRET;
    if (!isDesktopRuntime() || !secret || req.headers.get('x-dory-runtime-secret') !== secret) return new Response(null, { status: 404 });
    const session = await getSessionFromRequest(req);
    const userId = session?.user?.id;
    const org = resolveCurrentOrganizationId(session);
    if (!userId || !org || req.headers.get('x-dory-user-id') !== userId || req.headers.get('x-dory-organization-id') !== org) return new Response(null, { status: 403 });
    const access = await resolveOrganizationAccess(org, userId);
    if (
        !access?.isMember ||
        access.sourceScope !== null ||
        !access.permissions.workspace.read ||
        !access.permissions.connection.read ||
        !access.permissions.data.read ||
        !access.permissions.exports.run
    )
        return new Response(null, { status: 403 });
    try {
        const { destination, input } = request.parse(await readRequest(req));
        await saveResultFile(destination, input, req.signal);
        return Response.json({ ok: true });
    } catch (error) {
        const exists = error instanceof Error && 'code' in error && error.code === 'EEXIST';
        return Response.json(
            { error: exists ? 'FILE_EXISTS' : error instanceof Error && error.message === 'INVALID_RESULT_TYPE' ? 'INVALID_RESULT_TYPE' : 'SAVE_FAILED' },
            { status: exists ? 409 : 400 },
        );
    }
}
