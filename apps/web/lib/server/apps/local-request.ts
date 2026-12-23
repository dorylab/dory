import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';
import { isMacWebDevelopment } from '@dory/shared/runtime';
import { getWorkspaceRequestOrigin } from '../request-origin';

// NextRequest omits the peer address. Capture it before Next processes the
// request, so a Host or forwarded header alone cannot grant native app access.
const globals = process as typeof process & { doryAppPeer?: AsyncLocalStorage<boolean> };

export function trackAppPeer() {
    if (globals.doryAppPeer) return;
    const peer = new AsyncLocalStorage<boolean>();
    globals.doryAppPeer = peer;
    subscribe('http.server.request.start', message => {
        const { request } = message as { request: IncomingMessage };
        const address = request.socket.remoteAddress;
        peer.enterWith(address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1');
    });
}

export function isLocalAppDevelopmentRequest(req: Request) {
    if (!isMacWebDevelopment() || !globals.doryAppPeer?.getStore()) return false;
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(getWorkspaceRequestOrigin(req)).hostname);
}
