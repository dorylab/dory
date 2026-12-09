import { createHmac, timingSafeEqual } from 'node:crypto';

function signature(body: string) {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret) throw new Error('BETTER_AUTH_SECRET is required for Desktop organization access.');
    return createHmac('sha256', secret).update('dory:organization-access:v1:').update(body).digest('base64url');
}

export function issueAccessTicket(sessionId: string, organizationId: string) {
    const body = Buffer.from(JSON.stringify([sessionId, organizationId])).toString('base64url');
    return body + '.' + signature(body);
}

export function readAccessTicket(ticket: string) {
    const [body, mac, extra] = ticket.split('.');
    if (!body || !mac || extra !== undefined || ticket.length > 2048) return null;
    const expected = Buffer.from(signature(body));
    const actual = Buffer.from(mac);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const [sessionId, organizationId] = JSON.parse(Buffer.from(body, 'base64url').toString());
    return typeof sessionId === 'string' && typeof organizationId === 'string' ? { sessionId, organizationId } : null;
}
