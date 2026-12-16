import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { MAX_MESSAGE, viewStateSchema, connectionCall, localizedViewTitle } from '@getdory/app-protocol';
import { sampleDirectory, launchDriver } from './driver.mjs';
import { previewBackend } from './preview-backend.mjs';
import { sampleSource } from './sample.mjs';

const sampleNames = { en: 'Sample Events', zh: '示例事件', ja: 'サンプルイベント', es: 'Eventos de ejemplo' };
const locales = Object.keys(sampleNames);
const html = (locale, token) => `<!DOCTYPE html>
<html lang="${locale}"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="dory-session" content="${token}">
<title>Dory</title>
<style>
body { display:grid; margin:0; height:100dvh; grid-template-rows:auto auto minmax(0,1fr); font:14px system-ui }
nav { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 16px; border-bottom:1px solid color-mix(in srgb,CanvasText 14%,transparent) }
#caption { margin-inline-end:auto; color:color-mix(in srgb,CanvasText 70%,transparent) }
button,select { font:inherit; font-size:13px; color:inherit; padding:6px 8px; border:1px solid color-mix(in srgb,CanvasText 20%,transparent); border-radius:6px; background:Canvas; cursor:pointer; max-width:100% }
button:hover,select:hover { background:ButtonFace }
output { white-space:pre-wrap; font-family:monospace; max-height:35vh; overflow:auto; background:Mark; color:MarkText }
iframe { border:0; height:100%; width:100% }
</style></head><body>
<nav><strong>Dory</strong><span id="caption"></span>
<select id="page"></select>
<select id="locale">
<option value="en" lang="en">English</option><option value="zh" lang="zh">简体中文</option>
<option value="ja" lang="ja">日本語</option><option value="es" lang="es">Español</option>
</select>
<button disabled></button></nav>
<output role="alert"></output><iframe title="App" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script type="module" src="/_kit/browser.mjs"></script></body></html>`;

const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
};

export async function createPreview({ root, snapshot, locale = 'en', emit }) {
    const token = randomUUID();
    const path = '/_kit/' + randomUUID();
    const initialLocale = locales.includes(locale) ? locale : 'en';
    const script = await readFile(new URL('browser.mjs', import.meta.url));
    const clients = new Set();
    const states = new Map();
    let adapter, driver, opened;
    const views = () => {
        const { workspace } = snapshot().manifest;
        return workspace.views
            .filter(view => view.path)
            .sort((a, b) => Number(b.id === workspace.defaultView) - Number(a.id === workspace.defaultView))
            .map(view => ({
                id: view.id,
                path: view.path,
                titles: Object.fromEntries(locales.map(lang => [lang, localizedViewTitle(view, lang)])),
            }));
    };
    const send = payload => {
        for (const client of clients) client.write('data: ' + JSON.stringify(payload) + '\n\n');
    };
    const backend = previewBackend(snapshot, handle, emit);
    let bundle = snapshot().backend;
    const restart = () => {
        backend.cancel();
        driver?.close();
        driver = opened = undefined;
    };
    async function handle({ viewId, method, params, locale: requested }, res, signal) {
        const { manifest } = snapshot();
        if (!manifest.workspace.views.some(view => view.path && view.id === viewId)) throw Error('INVALID_VIEW');
        if (method === 'ready') return;
        const source = manifest.type === 'datasource';
        if (method === 'getViewState' || method === 'saveViewState') {
            const stateId = connectionCall.parse({ method, params }).params.viewId ?? viewId;
            if (source && params.viewId) throw Error('INVALID_VIEW');
            if (method === 'getViewState') return states.get(stateId) ?? {};
            if (!states.has(stateId) && states.size >= 128) throw Error('APP_BUSY');
            states.set(stateId, params.state);
            return;
        }
        if (source && !['getContext', 'listTables', 'describeTable', 'scan', 'invoke'].includes(method)) throw Error('FORBIDDEN');
        if (source && !driver) {
            driver = launchDriver(root, manifest.driver, sampleDirectory(root), () => {
                send({ driverStopped: true });
                restart();
            });
            opened = driver.request('open');
        }
        if (method === 'getContext') {
            const language = locales.includes(requested) ? requested : initialLocale;
            const features = source
                ? await opened
                : {
                      capabilities: manifest.permissions.filter(key => key !== 'workspace.openSqlConsole'),
                      methods: [],
                  };
            return backend.context({
                appId: manifest.id,
                appType: manifest.type,
                connectionId: 'sample',
                viewId,
                workspaceMode: manifest.workspace.mode,
                connectionName: source ? manifest.name : sampleNames[language],
                driverId: source ? manifest.driver.id : manifest.target.drivers.includes('duckdb') ? 'duckdb' : manifest.target.drivers[0],
                theme: 'light',
                locale: language,
                ...features,
            });
        }
        if (source) {
            const worker = driver;
            await opened;
            signal?.throwIfAborted();
            if (res.destroyed) throw Error('CANCELLED');
            const requestId = randomUUID();
            const abort = () => void worker.request('cancel', { requestId }).catch(() => {});
            if (signal) signal.addEventListener('abort', abort, { once: true });
            else res.once('close', abort);
            try {
                return await worker.request(method, params, requestId);
            } finally {
                if (signal) signal.removeEventListener('abort', abort);
                else res.off('close', abort);
            }
        }
        adapter ??= sampleSource(manifest.permissions);
        return adapter({ method, params });
    }
    const server = createServer(async (req, res) => {
        const deny = () => res.writeHead(403).end();
        if ('http://' + req.headers.host !== origin || !URL.canParse(req.url, origin)) return deny();
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        const url = new URL(req.url, origin);
        if (url.origin !== origin) return deny();
        if (req.method === 'POST') {
            if (url.pathname !== '/_kit/call' || req.headers.origin !== origin || req.headers['x-dory-session'] !== token) return deny();
            try {
                let raw = '';
                for await (const chunk of req.setEncoding('utf8')) {
                    raw += chunk;
                    if (Buffer.byteLength(raw) > MAX_MESSAGE) return deny();
                }
                const call = JSON.parse(raw);
                if (call.method === 'backend') {
                    await backend.execute(call, res);
                    return;
                }
                if (call.method === 'ack') {
                    backend.ack(call);
                    return void res.end('{}');
                }
                let reply;
                if (call.method === 'openView') {
                    const target = snapshot().manifest.workspace.views.find(v => (v.builtin || v.id) === call.params.view);
                    if (!target) throw Error('INVALID_VIEW');
                    if (target.path && call.params.params) {
                        const params = viewStateSchema.parse(call.params.params);
                        const previous = states.get(target.id);
                        if (snapshot().manifest.type === 'datasource' && params.table !== undefined && previous?.table !== params.table) {
                            states.set(target.id, params);
                        } else states.set(target.id, viewStateSchema.parse({ ...previous, ...params }));
                    }
                    reply = { openView: target.builtin || target.id };
                } else reply = { result: await handle(call, res) };
                res.end(JSON.stringify(reply));
            } catch (error) {
                res.end(JSON.stringify({ error: error.message }));
            }
            return;
        }
        if (req.method !== 'GET') return deny();
        if (url.pathname === path) {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'",
            }).end(html(initialLocale, token));
        } else if (url.pathname === '/_kit/browser.mjs') {
            res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
        } else if (url.pathname === path + '/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            clients.add(res);
            res.write('data: ' + JSON.stringify({ views: views() }) + '\n\n');
            res.on('close', () => clients.delete(res));
        } else {
            let pathname;
            try {
                pathname = decodeURIComponent(url.pathname);
            } catch {
                return deny();
            }
            const key = pathname.replace(/^\/dory-app\//, '/').replace(/\/$/, '/index.html');
            const value = snapshot().assets[key];
            if (typeof value !== 'string') return void res.writeHead(404).end();
            res.writeHead(200, {
                'X-Content-Type-Options': 'nosniff',
                'Content-Type': mime[extname(key)] ?? 'application/octet-stream',
                'Access-Control-Allow-Origin': 'null',
                'Content-Security-Policy':
                    "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:",
            }).end(Buffer.from(value, 'base64'));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    let identity = JSON.stringify(snapshot().manifest);
    return {
        url: origin + path,
        publish({ manifest, update, backend: nextBackend }) {
            if (bundle !== nextBackend) backend.cancel();
            bundle = nextBackend;
            const next = JSON.stringify(manifest);
            if (identity !== next) {
                restart();
                backend.cancel(true);
                states.clear();
                adapter = undefined;
                identity = next;
            }
            send(update ? { update } : { views: views() });
        },
        error(message) {
            send({ error: message });
        },
        restart() {
            restart();
            send({ views: views() });
        },
        close() {
            restart();
            for (const client of clients) client.end();
            server.close();
            server.closeAllConnections();
        },
    };
}
