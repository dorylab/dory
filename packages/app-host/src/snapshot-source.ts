import { createHmac, timingSafeEqual } from 'node:crypto';

type Viewer = { userId: string; organizationId: string; loginId: string };
type Source = { id: string; name: string; driverId: string };

// Desktop's installed app registry is private to Main. Only attest display
// metadata for the current login. Never expose paths, grants or the runtime key.
function signature(secret: string, viewer: Viewer, sid: string, payload: string) {
    return createHmac('sha256', secret)
        .update(JSON.stringify(['dory.snapshot-source.v1', viewer.userId, viewer.organizationId, viewer.loginId, sid, payload]))
        .digest();
}

export function attestSource(secret: string, viewer: Viewer, sid: string, { id, name, driverId }: Source) {
    const payload = Buffer.from(JSON.stringify({ id, name, driverId, expires: Date.now() + 15000 })).toString('base64url');
    return payload + '.' + signature(secret, viewer, sid, payload).toString('base64url');
}

export function verifiedSource(secret: string, viewer: Viewer, sid: string, proof: string): Source | null {
    if (!secret || !sid || !/^[a-zA-Z0-9_-]{1,4096}\.[a-zA-Z0-9_-]{43}$/.test(proof)) return null;
    const [payload, mac] = proof.split('.');
    if (!timingSafeEqual(signature(secret, viewer, sid, payload), Buffer.from(mac, 'base64url'))) return null;
    const { id, name, driverId, expires } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return expires > Date.now() ? { id, name, driverId } : null;
}
