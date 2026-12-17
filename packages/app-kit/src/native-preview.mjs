import { randomUUID } from 'node:crypto';
import { once, EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join, resolve } from 'node:path';
import { createServer as viteServer } from 'vite';
import { appViteConfig, frontendFiles, frontendPublicFiles } from './vite.mjs';

// Only this small subset of Vite's HTTP surface belongs in a preview. In
// particular, don't expose editor integration, arbitrary virtual modules,
// source maps, or the filesystem URLs used internally for dependency imports.
function resource(files, path) {
    const name = decodeURIComponent(path);
    if (/[\\%?#\0]/.test(name) || name.split('/').some(segment => segment === '.' || segment === '..')) return false;
    if (name === '@vite/client' || name === '@react-refresh') return true;
    if (name.startsWith('@fs/')) {
        const file = resolve('/' + name.slice(4));
        if (file.startsWith(files.frontend + '/')) return false;
        files.assertAllowed(file, true);
        return true;
    }
    if (name.startsWith('@') || name.startsWith('__') || isAbsolute(name)) return false;
    files.assertAllowed(join(files.frontend, name), true);
    const file = join(files.frontend, 'public', name);
    if (existsSync(file)) files.assertAllowed(file, true);
    return true;
}

export async function nativePreview(root, parentOrigin) {
    const files = frontendFiles(root);
    const base = '/__dory-preview/' + randomUUID() + '/';
    let active;
    const server = createServer((req, res) => {
        const deny = () => res.writeHead(403).end();
        if (!active || req.method !== 'GET' || !req.url.startsWith(base) || req.headers.host !== serverHost) return deny();
        if (req.headers.origin && req.headers.origin !== 'null') return deny();
        try {
            const [path] = req.url.slice(base.length).split('?');
            if (!resource(files, path)) return deny();
        } catch {
            return deny();
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader(
            'Content-Security-Policy',
            'sandbox allow-scripts; frame-ancestors ' +
                parentOrigin +
                "; default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' data: blob:; media-src data: blob:; font-src 'self' data:; connect-src 'self' ws://" +
                serverHost,
        );
        active.vite.middlewares(req, res);
    });
    server.on('upgrade', (req, socket, head) => {
        // Vite validates its own per-server WebSocket token after this gate.
        if (!active || req.headers.host !== serverHost || req.headers.origin !== 'null' || req.headers['sec-websocket-protocol'] !== 'vite-hmr' || req.url.split('?')[0] !== base)
            return socket.destroy();
        active.ws.emit('upgrade', req, socket, head);
    });
    async function configure() {
        const config = await appViteConfig(root, 'serve');
        await frontendPublicFiles(root);
        const ws = new EventEmitter();
        const vite = await viteServer({
            ...config,
            base,
            server: {
                host: '127.0.0.1',
                middlewareMode: true,
                cors: { origin: 'null' },
                fs: { strict: true, allow: files.allow },
                ws: { server: ws },
                hmr: { overlay: false },
                watch: { ignored: [join(root, 'backend/**'), join(root, 'driver/**'), join(root, 'shared/**')] },
            },
            plugins: [
                ...config.plugins,
                {
                    name: 'dory:preview-bridge',
                    transformIndexHtml: {
                        order: 'pre',
                        handler() {
                            // Full navigation also requires a new one-shot channel.
                            return [
                                {
                                    tag: 'script',
                                    attrs: { type: 'module' },
                                    children: `
                                const report = message => parent.postMessage({ type: 'dory:dev-error', message }, '${parentOrigin}');
                                const hot = import.meta.hot;
                                hot.on('vite:error', () => report('FRONTEND_BUILD_FAILED'));
                                hot.on('vite:afterUpdate', () => report(''));
                                hot.on('vite:beforeFullReload', () => parent.postMessage({ type: 'dory:reload' }, '${parentOrigin}'));
                                addEventListener('error', () => report('FRONTEND_ERROR'));
                                addEventListener('unhandledrejection', () => report('FRONTEND_ERROR'));
                            `,
                                },
                            ];
                        },
                    },
                },
            ],
        });
        const previous = active;
        active = { vite, ws };
        await previous?.vite.close();
    }
    function close() {
        server.close();
        server.closeAllConnections();
        return active?.vite.close();
    }
    let serverHost;
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        serverHost = '127.0.0.1:' + server.address().port;
        await configure();
        const origin = 'http://' + serverHost;
        return { origin, base: origin + base.slice(0, -1), configure, close };
    } catch (error) {
        await close();
        throw error;
    }
}
