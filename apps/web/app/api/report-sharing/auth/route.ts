import type { NextRequest } from 'next/server';
import { getDBService } from '@dory/database';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { authorization, authorizeDevice, challengeFor, deviceResponse, readSmallJson } from '@/lib/server/report-sharing/protocol';

export function POST(req: NextRequest) {
    return deviceResponse(req, async () => {
        const input = authorization.parse(await readSmallJson(req));
        const session = input.action === 'decide' ? await getSessionFromRequest(req) : null;
        const actor =
            session && !isAnonymousUser(session.user) && input.action === 'decide'
                ? { userId: session.user.id, session: challengeFor(input.id + ':' + session.session.id) }
                : undefined;
        return authorizeDevice(await getDBService(), req, input, actor);
    });
}
