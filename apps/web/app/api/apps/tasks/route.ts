import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { getDBService } from '@dory/database';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isSameOrigin } from '@/lib/server/apps/requests';
import { pluginTask } from '@/lib/server/apps/plugin-tasks';

export async function POST(req: NextRequest) {
    if (!isSameOrigin(req) || req.headers.get('content-type') !== 'application/json') return new Response(null, { status: 403 });
    const session = await getSessionFromRequest(req);
    const userId = session?.user?.id;
    if (!userId || isAnonymousUser(session.user) || userId !== req.headers.get('x-dory-user-id')) return new Response(null, { status: 403 });
    const organizationId = resolveCurrentOrganizationId(session);
    if (!organizationId || organizationId !== req.headers.get('x-dory-organization-id')) return new Response(null, { status: 403 });
    try {
        const { connectionId, args, appId, version, configVersion } = z
            .strictObject({
                connectionId: z.string().startsWith('app_').max(160),
                args: z.record(z.string(), z.unknown()),
                appId: z.string(),
                version: z.string(),
                configVersion: z.int(),
            })
            .parse(await req.json());
        const result = await pluginTask(await getDBService(), { organizationId, userId, connectionId }, args, undefined, { appId, version, configVersion });
        return Response.json(result, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
        return Response.json({ error: String(error).includes('SNAPSHOT_CHANGED') ? 'SNAPSHOT_CHANGED' : 'TASK_UNAVAILABLE' }, { status: 400 });
    }
}
