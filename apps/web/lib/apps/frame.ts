import { APP_API_VERSION } from '@getdory/app-protocol';

// crypto.randomUUID requires a secure context. A self-hosted LAN may use HTTP.
export function requestToken(): string {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

export function mountFrame(iframe: HTMLIFrameElement, origin: string, path: string, connected: (port: MessagePort) => void, apiVersion: number = APP_API_VERSION) {
    const server = origin.startsWith('/dory-app/');
    const nonce = server ? requestToken() : '';
    function connect(event: MessageEvent) {
        if (!iframe.contentWindow || event.source !== iframe.contentWindow || event.data?.type !== 'dory:hello' || event.data.apiVersion !== apiVersion) return;
        if (server) {
            // 'null' alone cannot authenticate an opaque frame. Bind the transferred
            // port to this navigation and consume its challenge exactly once.
            if (event.origin !== 'null' || event.data.nonce !== nonce || event.ports.length !== 1) return;
            window.removeEventListener('message', connect);
            connected(event.ports[0]);
        } else {
            if (event.origin !== origin) return;
            const { port1, port2 } = new MessageChannel();
            connected(port1);
            iframe.contentWindow.postMessage({ type: 'dory:connect', apiVersion }, origin, [port2]);
        }
    }
    window.addEventListener('message', connect);
    iframe.src = origin + path + (server ? '#dory-nonce=' + nonce : '');
    return () => window.removeEventListener('message', connect);
}
