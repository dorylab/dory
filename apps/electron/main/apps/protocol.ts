import { BrowserWindow, protocol, session } from 'electron';
import { realpath, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Manifest } from '@dory/app-protocol';

const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.txt': 'text/plain',
    '.html': 'text/html',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
};
const policy =
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; worker-src 'none'";
type Source = { root: string; origin: string; loaded?: Set<string> };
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
        this.sources.set(key, source);
        return { origin: source.origin, release: () => this.sources.delete(key) };
    }
    private async serve(request: Request) {
        try {
            const url = new URL(request.url);
            const source = this.sources.get(url.hostname);
            const relative = decodeURIComponent(url.pathname).replace(/^\//, '');
            if (!source || request.method !== 'GET' || /[\\:\x00-\x1f]/.test(relative) || relative.split('/').some(x => x === '..' || x === '.' || x.endsWith('.asar')))
                return new Response(null, { status: 403 });
            const filename = path.resolve(source.root, relative, url.pathname.endsWith('/') ? 'index.html' : '');
            const type = mime[path.extname(filename)];
            if (!type || !filename.startsWith(source.root + path.sep) || (await realpath(filename)) !== filename) return new Response(null, { status: 404 });
            const body = new Uint8Array(await readFile(filename));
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
        // Chromium omits Resource Timing entries for custom protocols. Check the
        // script and stylesheet responses actually served by our handler.
        const served = new Set<string>();
        const asset = this.mount(root, manifest, served);
        const probe = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
        probe.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        probe.webContents.on('will-navigate', event => event.preventDefault());
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const loaded = async () => {
                const failed = new Set<string>();
                probe.webContents.on('did-fail-load', () => failed.add('page'));
                const pages = new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))]);
                for (const page of pages) {
                    served.clear();
                    await probe.loadURL(asset.origin + page);
                    const urls: string[] | null = await probe.webContents.executeJavaScript(
                        `document.readyState === 'complete' && document.body.childElementCount > 0
                            ? [...document.querySelectorAll('script[src]:not([nomodule]),link[rel="stylesheet"]')].map(el => el.src || el.href) : null`,
                    );
                    if (!served.has(page) || !urls || failed.size || urls.some(url => !url.startsWith(asset.origin + '/') || !served.has(new URL(url).pathname))) {
                        throw new Error('APP_HEALTH_FAILED');
                    }
                }
            };
            await Promise.race([
                loaded(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('APP_HEALTH_FAILED')), 15000);
                }),
            ]);
        } finally {
            clearTimeout(timer);
            if (!probe.isDestroyed()) probe.destroy();
            asset.release();
        }
    }
}
