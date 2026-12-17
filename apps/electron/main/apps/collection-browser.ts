import { BrowserWindow, session, type Session } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { MAX_MESSAGE, type DriverInvocationContext } from '@getdory/app-protocol';

// The host chooses destinations. No URL, profile, script or debugging address
// from the workspace frame is accepted as a browser configuration.
const sites = {
    bilibili: {
        home: 'https://www.bilibili.com/',
        login: 'https://passport.bilibili.com/login',
        domains: ['bilibili.com', 'hdslb.com', 'biliimg.com', 'bilivideo.com', 'geetest.com', 'geevisit.com'],
    },
    zhihu: {
        home: 'https://www.zhihu.com/',
        login: 'https://www.zhihu.com/signin',
        domains: ['zhihu.com', 'zhimg.com', 'geetest.com', 'geevisit.com'],
    },
};
type Site = keyof typeof sites;
type Identity = { userId: string; organizationId: string; appId: string; connectionId: string };

export function browserPartition(identity: Identity, site: Site) {
    const { userId, organizationId, appId, connectionId } = identity;
    return (
        'persist:dory-collection-' +
        createHash('sha256')
            .update(JSON.stringify([userId, organizationId, appId, connectionId, site]))
            .digest('hex')
    );
}

export function allowedRequest(site: Site, raw: string, main: boolean) {
    const url = URL.parse(raw);
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return false;
    const policy = sites[site];
    if (main) return url.origin === new URL(policy.home).origin || url.origin === new URL(policy.login).origin;
    return policy.domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
}

const configured = new WeakSet<Session>();
function isolatedSession(key: string, site: Site) {
    const profile = session.fromPartition(key);
    if (!configured.has(profile)) {
        profile.setPermissionRequestHandler((_web, _permission, done) => done(false));
        profile.setPermissionCheckHandler(() => false);
        profile.setDevicePermissionHandler(() => false);
        profile.on('will-download', event => event.preventDefault());
        profile.webRequest.onBeforeRequest((details, callback) => {
            callback({ cancel: !allowedRequest(site, details.url, details.resourceType === 'mainFrame') });
        });
        configured.add(profile);
    }
    return profile;
}

function createPage(profile: Session, site: Site, interactive: boolean) {
    const win = new BrowserWindow({
        width: 1080,
        height: 780,
        show: interactive,
        autoHideMenuBar: true,
        title: new URL(sites[site].login).hostname,
        webPreferences: {
            session: profile,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            devTools: false,
            disableDialogs: true,
            backgroundThrottling: false,
        },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
        if (!allowedRequest(site, url, true)) event.preventDefault();
    });
    win.on('page-title-updated', event => event.preventDefault());
    win.webContents.on('did-navigate', (_event, url) => {
        if (!win.isDestroyed() && allowedRequest(site, url, true)) win.setTitle('Dory · ' + new URL(url).hostname);
    });
    return win;
}

// OpenCLI speaks CDP over WebSocket. Serve just the page operations needed by
// the adapters on a single-use private Unix socket, never a Chromium debug port.
async function withPage(profile: Session, site: Site, signal: AbortSignal, invoke: (context: DriverInvocationContext) => Promise<unknown>) {
    const directory = await mkdtemp('/tmp/dory-page-');
    const file = directory + '/channel';
    const path = '/' + randomUUID();
    const server = createServer((_req, reply) => reply.writeHead(404).end());
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
    let connected = false;
    let loginRequired = false;
    let win: BrowserWindow | undefined;
    const close = () => {
        for (const socket of sockets.clients) socket.terminate();
        if (server.listening) server.close();
        server.closeAllConnections();
        if (win && !win.isDestroyed()) win.destroy();
    };
    try {
        signal.throwIfAborted();
        win = createPage(profile, site, false);
        const contents = win.webContents;
        const home = sites[site].home;
        const contentsId = contents.id;
        const guard = () => {
            const url = URL.parse(contents.getURL());
            if (url && (url.origin === 'https://passport.bilibili.com' || /^\/(signin|login|account\/unhuman)/.test(url.pathname))) loginRequired = true;
            if (loginRequired || !url || url.origin !== new URL(home).origin) throw Error('Access denied');
        };
        profile.webRequest.onCompleted(details => {
            if (
                details.webContentsId === contentsId &&
                [401, 403, 412].includes(details.statusCode) &&
                /\/(api\/v3\/feed|x\/web-interface\/(wbi\/search|popular))/.test(new URL(details.url).pathname)
            )
                loginRequired = true;
        });
        server.on('upgrade', (req, socket, head) => {
            if (connected || req.url !== path || req.headers.origin || signal.aborted) return socket.destroy();
            connected = true;
            sockets.handleUpgrade(req, socket, head, ws => {
                ws.on('error', () => ws.terminate());
                const send = (reply: unknown) => {
                    if (ws.readyState !== WebSocket.OPEN) return;
                    const data = JSON.stringify(reply);
                    if (Buffer.byteLength(data) > MAX_MESSAGE) throw Error('Too large');
                    ws.send(data);
                };
                let busy = false;
                ws.on('message', async raw => {
                    if (busy) return ws.terminate();
                    busy = true;
                    let id: number | undefined;
                    try {
                        const message = JSON.parse(raw.toString());
                        if (!Number.isSafeInteger(message.id)) return ws.terminate();
                        id = message.id;
                        const { method, params } = message;
                        signal.throwIfAborted();
                        switch (method) {
                            case 'Page.enable':
                            case 'Page.addScriptToEvaluateOnNewDocument':
                                // Do not install adapter initialization scripts on new documents.
                                send({ id, result: {} });
                                break;
                            case 'Page.navigate':
                                if (typeof params?.url !== 'string' || new URL(params.url).href !== home) throw Error('Invalid destination');
                                await contents.loadURL(home);
                                guard();
                                send({ id, result: {} });
                                send({ method: 'Page.loadEventFired', params: {} });
                                break;
                            case 'Runtime.evaluate': {
                                guard();
                                if (typeof params?.expression !== 'string') throw Error('Invalid expression');
                                const value = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: params.expression }]);
                                // Bilibili can report a sign-in challenge in a successful HTTP response.
                                // /nav can still supply signing keys for anonymous searches.
                                if (site === 'bilibili' && value && [-101, -111, -403].includes(value.code) && !value.data?.wbi_img) loginRequired = true;
                                guard();
                                send({ id, result: { result: { value } } });
                                break;
                            }
                            default:
                                throw Error('Unsupported operation');
                        }
                    } catch {
                        send({ id, error: { code: -32000, message: 'Collection page unavailable' } });
                    } finally {
                        busy = false;
                    }
                });
            });
        });
        server.listen(file);
        await once(server, 'listening');
        signal.throwIfAborted();
        signal.addEventListener('abort', close, { once: true });
        const reply = await invoke({ browser: { site, endpoint: 'ws+unix://' + file + ':' + path } });
        signal.throwIfAborted();
        return loginRequired ? { ok: false, error: 'login' } : reply;
    } finally {
        profile.webRequest.onCompleted(null);
        signal.removeEventListener('abort', close);
        close();
        sockets.close();
        await rm(directory, { recursive: true, force: true });
    }
}

export class CollectionBrowser {
    private readonly logins = new Map<string, { sid: string; win: BrowserWindow }>();
    private readonly pending = new Set<string>();

    revoke(sid: string) {
        for (const item of this.logins.values()) if (item.sid === sid) item.win.destroy();
    }

    async run(identity: Identity, sid: string, method: string, args: Record<string, unknown>, signal: AbortSignal, invoke: (context: DriverInvocationContext) => Promise<unknown>) {
        signal.throwIfAborted();
        if (method !== 'browserSession' && method !== 'collectWithBrowser') throw Error('INVALID_REQUEST');
        const action = method === 'browserSession' ? args.action : 'collect';
        if (method === 'browserSession' && !['status', 'login', 'clear'].includes(String(action))) throw Error('INVALID_REQUEST');
        if (action === 'status') return { ok: true, data: { available: process.platform === 'darwin' } };
        const site = args.site;
        if (process.platform !== 'darwin' || (site !== 'zhihu' && site !== 'bilibili')) throw Error('FORBIDDEN');
        const key = browserPartition(identity, site);
        const existing = this.logins.get(key);
        if (existing) {
            existing.win.focus();
            return { ok: false, error: 'closeLogin' };
        }
        if (this.pending.has(key)) return { ok: false, error: 'busy' };
        this.pending.add(key);
        try {
            const profile = isolatedSession(key, site);
            if (action === 'clear') {
                await profile.clearData();
                return { ok: true, data: null };
            }
            if (action === 'login') {
                const win = createPage(profile, site, true);
                this.logins.set(key, { sid, win });
                win.once('closed', () => {
                    this.logins.delete(key);
                    void profile.cookies.flushStore().catch(() => {});
                });
                const loading = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
                try {
                    await Promise.race([once(win.webContents, 'dom-ready', { signal: loading }), win.loadURL(sites[site].login)]);
                    return { ok: true, data: null };
                } catch {
                    if (!win.isDestroyed()) win.destroy();
                    return { ok: false, error: signal.aborted ? 'cancelled' : 'embeddedFailed' };
                }
            }
            if (method !== 'collectWithBrowser') throw Error('INVALID_REQUEST');
            return await withPage(profile, site, signal, invoke);
        } finally {
            this.pending.delete(key);
        }
    }
}
