import type { NextRequest } from 'next/server';

// Observability may reuse verified IDs without another auth lookup. Never retain
// session tokens, or use this best-effort metadata to authorize a request.
const requestIdentities = new WeakMap<NextRequest, { userId: string; sessionId?: string }>();

export function resolvedRequestIdentity(req?: NextRequest | null) {
    return req ? requestIdentities.get(req) : undefined;
}

export function recordRequestIdentity(req: NextRequest, userId?: string, sessionId?: string) {
    if (userId) requestIdentities.set(req, { userId, sessionId });
    else requestIdentities.delete(req);
}
