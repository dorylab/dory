import { BrowserWindow, protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hasNativeExplorerEntry, type Manifest } from '@getdory/app-protocol';

import { resolveAsset, assetType } from '@dory/app-host/assets';

const policy =
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src data: blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; worker-src 'none'";
// Executed in the isolated parent page. No preload, driver or user context is available here.
async function probeView(origin: string, page: string, apiVersion: number) {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.referrerPolicy = 'no-referrer';
    const loaded = new Promise<void>(resolve => {
        frame.onload = () => resolve();
    });
    const ready = new Promise<void>(resolve => {
        function connect(event: MessageEvent) {
            if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.type !== 'dory:hello' || event.data.apiVersion !== apiVersion) return;
            window.removeEventListener('message', connect);
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = ({ data }) => {
                if (typeof data?.id !== 'string' || !data.id || data.id.length > 128) return;
                if (data.method !== 'ready' || !data.params || typeof data.params !== 'object' || Array.isArray(data.params) || Object.keys(data.params).length) {
                    port1.postMessage({ id: data.id, error: 'FORBIDDEN' });
                    return;
                }
                port1.postMessage({ id: data.id });
                port1.close();
                resolve();
            };
            frame.contentWindow?.postMessage({ type: 'dory:connect', apiVersion }, origin, [port2]);
        }
        window.addEventListener('message', connect);
    });
    frame.src = origin + page;
    document.body.replaceChildren(frame);
    await Promise.all([loaded, ready]);
}

type Source = { origin: string; loaded?: Set<string> } & ({ root: string } | { snapshot: () => ReadonlyMap<string, Buffer> });
export class AppResources {
    private readonly sources = new Map<string, Source>();
    register() {
        protocol.handle('dory-app', request => this.serve(request));
        // CSP protects subresource loads. Also reject navigation and beacon requests
        // initiated by an app to any other origin (including the local Next server).
        session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
            const origin = details.frame?.origin;
            callback({ cancel: Boolean(origin?.startsWith('dory-app://') && !details.url.startsWith(origin + '/')) });
        });
    }
    mount(root: string, manifest: Manifest, loaded?: Set<string>) {
        const key = randomUUID();
        const source = { origin: 'dory-app://' + key, root: path.join(root, manifest.ui.root), loaded };
        if (!hasNativeExplorerEntry(manifest)) this.sources.set(key, source);
        return { origin: source.origin, release: () => this.sources.delete(key) };
    }
    mountDevelopment(snapshot: () => ReadonlyMap<string, Buffer>) {
        const key = randomUUID();
        const origin = 'dory-app://' + key;
        this.sources.set(key, { origin, snapshot });
        return { origin, release: () => this.sources.delete(key) };
    }
    private async serve(request: Request) {
        try {
            const url = new URL(request.url);
            const source = this.sources.get(url.hostname);
            if (!source || request.method !== 'GET') return new Response(null, { status: 403 });
            const pathname = decodeURIComponent(url.pathname);
            let type: string;
            let body: Uint8Array<ArrayBuffer>;
            if ('snapshot' in source) {
                // Only bytes from a completed build. Never proxy requests back to the CLI.
                const key = pathname.endsWith('/') ? pathname + 'index.html' : pathname;
                type = assetType(key);
                const asset = source.snapshot().get(key);
                if (!type || !asset) return new Response(null, { status: 404 });
                body = new Uint8Array(asset);
            } else {
                const asset = await resolveAsset(source.root, pathname);
                if (!asset) return new Response(null, { status: 404 });
                type = asset.type;
                body = new Uint8Array(await readFile(asset.path));
            }
            source.loaded?.add(url.pathname);
            return new Response(body, {
                headers: {
                    'Content-Type': type,
                    'Content-Security-Policy': policy,
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'no-store',
                    'Referrer-Policy': 'no-referrer',
                },
            });
        } catch {
            return new Response(null, { status: 404 });
        }
    }
    async health(root: string, manifest: Manifest) {
        // A native-only workspace has no iframe to probe. The driver handshake runs separately.
        if (hasNativeExplorerEntry(manifest)) return;
        // Intercept the SDK's loopback parent entirely in memory. This partition has
        // neither a listening socket nor access to the desktop session or its cookies.
        const id = randomUUID();
        const parent = 'http://127.0.0.1:65530/' + id;
        const isolated = session.fromPartition('dory-probe-' + id, { cache: false });
        const probe = new BrowserWindow({ show: false, webPreferences: { session: isolated, nodeIntegration: false, contextIsolation: true, sandbox: true } });
        const served = new Set<string>();
        const asset = this.mount(root, manifest, served);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            isolated.setPermissionCheckHandler(() => false);
            isolated.setPermissionRequestHandler((_, __, allow) => allow(false));
            isolated.webRequest.onBeforeRequest((details, callback) => {
                const allowed = details.resourceType === 'mainFrame' ? details.url === parent : details.url.startsWith(asset.origin + '/');
                callback({ cancel: !allowed });
            });
            isolated.protocol.handle('http', request => {
                if (request.url !== parent) return new Response(null, { status: 403 });
                return new Response('<!doctype html><body></body>', {
                    headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; frame-src " + asset.origin },
                });
            });
            isolated.protocol.handle('dory-app', request => this.serve(request));
            probe.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            probe.webContents.on('will-navigate', event => event.preventDefault());
            const failure = new Promise<never>((_, reject) => {
                const fail = () => reject(new Error('APP_HEALTH_FAILED'));
                probe.webContents.on('did-fail-load', fail);
                probe.webContents.on('render-process-gone', fail);
                probe.webContents.on('console-message', event => {
                    if (event.level === 'error' && event.message.startsWith('Uncaught')) fail();
                });
                timer = setTimeout(fail, 15000);
            });
            const loaded = async () => {
                await probe.loadURL(parent);
                const pages = new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))]);
                for (const page of pages) {
                    served.clear();
                    await probe.webContents.executeJavaScript(`(${probeView.toString()})(${JSON.stringify(asset.origin)}, ${JSON.stringify(page)}, ${manifest.apiVersion})`);
                    const [frame] = probe.webContents.mainFrame.frames;
                    if (!frame || frame.url !== asset.origin + page || !served.has(page)) throw new Error('APP_HEALTH_FAILED');
                    // Chromium omits Resource Timing for custom schemes. Check the
                    // script and stylesheet responses served to this exact frame.
                    const urls = await frame.executeJavaScript(
                        `document.readyState === 'complete' && document.body.childElementCount > 0
                            ? [...document.querySelectorAll('script[src]:not([nomodule]),link[rel="stylesheet"]')].map(el => el.src || el.href) : null`,
                    );
                    if (!Array.isArray(urls) || urls.some(url => typeof url !== 'string' || !url.startsWith(asset.origin + '/') || !served.has(new URL(url).pathname))) {
                        throw new Error('APP_HEALTH_FAILED');
                    }
                }
            };
            await Promise.race([loaded(), failure]);
        } finally {
            clearTimeout(timer);
            if (!probe.isDestroyed()) probe.destroy();
            isolated.protocol.unhandle('http');
            isolated.protocol.unhandle('dory-app');
            isolated.webRequest.onBeforeRequest(null);
            asset.release();
            await isolated.clearStorageData();
        }
    }
}
