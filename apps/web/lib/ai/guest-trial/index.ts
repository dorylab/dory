import 'server-only';

import { randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { getDBService } from '@dory/database';

import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { createGuestTrial, guestTrialEnabled, GuestTrialError, hashIdentifier, installationHash, networkHash, tokenHash, type GuestTrial } from './policy';

export { GuestTrialError, guestTrialErrorResponse, guestTrialEnabled, type GuestTrial, type GuestReservation } from './policy';

export async function resolveGuestTrial(req: NextRequest): Promise<GuestTrial | null> {
    const hasCredential = req.headers.has('x-dory-guest-token');
    const hasInstallation = req.headers.has('x-dory-guest-installation');
    if (!guestTrialEnabled()) {
        if (hasCredential || hasInstallation) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
        return null;
    }
    if (hasCredential) {
        const installation = installationHash(req.headers);
        const credentialHash = tokenHash(req.headers);
        const { guestAi } = await getDBService();
        if (!(await guestAi.valid(installation, credentialHash))) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
        return createGuestTrial(guestAi, { kind: 'credential', credentialHash }, installation, networkHash(req.headers));
    }
    const user = (await getSessionFromRequest(req))?.user;
    if (!user?.id || !isAnonymousUser(user)) {
        if (hasInstallation) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
        return null;
    }
    const { guestAi } = await getDBService();
    return createGuestTrial(guestAi, { kind: 'session', userId: user.id }, installationHash(req.headers, user.id), networkHash(req.headers));
}

export async function issueGuestCredential(req: NextRequest) {
    const installation = installationHash(req.headers);
    const network = networkHash(req.headers);
    const previous = req.headers.has('x-dory-guest-token') ? tokenHash(req.headers) : undefined;
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000);
    const { guestAi } = await getDBService();
    const result = await guestAi.issue({ installation, network, tokenHash: hashIdentifier('token', token), createdAt, expiresAt }, previous);
    if (result === 'invalid') throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
    if (result === 'rate') throw new GuestTrialError('AI_GUEST_RATE_LIMITED', 60);
    return { token, expiresAt: expiresAt.toISOString() };
}

export async function revokeGuestCredential(req: NextRequest) {
    const installation = installationHash(req.headers);
    const hash = tokenHash(req.headers);
    const { guestAi } = await getDBService();
    await guestAi.revoke(installation, hash);
}
