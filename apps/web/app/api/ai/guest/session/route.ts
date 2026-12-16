import type { NextRequest } from 'next/server';
import { guestTrialEnabled, GuestTrialError, guestTrialErrorResponse, issueGuestCredential, revokeGuestCredential } from '@/lib/ai/guest-trial';

export const runtime = 'nodejs';

async function session(req: NextRequest) {
    if (!guestTrialEnabled()) return new Response(null, { status: 404 });
    try {
        if (req.method === 'DELETE') {
            await revokeGuestCredential(req);
            return new Response(null, { status: 204 });
        }
        return Response.json(await issueGuestCredential(req), { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        return guestTrialErrorResponse(error instanceof GuestTrialError ? error : new GuestTrialError('AI_GUEST_UNAVAILABLE'));
    }
}

export { session as POST, session as DELETE };
