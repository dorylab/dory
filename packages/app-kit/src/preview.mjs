import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { MAX_MESSAGE, viewStateSchema, connectionCall } from '@getdory/app-protocol';
import { sampleDirectory, launchDriver } from './driver.mjs';
import { sampleSource } from './sample.mjs';

const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Dory · Browser preview</title>
<style>
body { display:grid; margin:0; height:100vh; grid-template-rows:auto auto 1fr; font:14px system-ui }
nav { display:flex; align-items:center; gap:16px; padding:10px 14px; border-bottom:1px solid ButtonBorder }
button,select { font:inherit; padding:3px 8px }
output { white-space:pre-wrap; font-family:monospace; max-height:35vh; overflow:auto; background:Mark; color:MarkText }
iframe { border:0; height:100%; width:100% }
</style></head><body>
<nav><strong>Dory</strong>Browser preview · Sample data<select aria-label="Page"></select><button>Reload</button></nav>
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

export async function createPreview({ root, snapshot }) {
    const token = randomUUID();
    const path = '/_kit/' + token;
    const script = await readFile(new URL('browser.mjs', import.meta.url));
    const clients = new Set();
    const states = new Map();
    let adapter, driver, opened;
    const views = () => {
        const { workspace } = snapshot().manifest;
        return workspace.views.filter(view => view.path).sort((a, b) => Number(b.id === workspace.defaultView) - Number(a.id === workspace.defaultView));
    };
    const send = payload => {
        for (const client of clients) client.write('data: ' + JSON.stringify(payload) + '\n\n');
    };
    const restart = () => {
        driver?.close();
        driver = opened = undefined;
    };
    async function handle({ viewId, method, params }, res) {
        const { manifest } = snapshot();
        if (!views().some(view => view.id === viewId)) throw Error('INVALID_VIEW');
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
                send({ error: 'Sample driver stopped. Save a change to restart.' });
                restart();
            });
            opened = driver.request('open');
        }
        if (method === 'getContext') {
            const features = source
                ? await opened
                : {
                      capabilities: manifest.permissions.filter(key => key !== 'workspace.openSqlConsole'),
                      methods: [],
                  };
            return {
                appId: manifest.id,
                appType: manifest.type,
                connectionId: 'sample',
                viewId,
                workspaceMode: manifest.workspace.mode,
                connectionName: source ? manifest.name : 'Sample Events',
                driverId: source ? manifest.driver.id : manifest.target.drivers.includes('duckdb') ? 'duckdb' : manifest.target.drivers[0],
                theme: 'light',
                locale: 'en',
                ...features,
            };
        }
        if (source) {
            const worker = driver;
            await opened;
            if (res.destroyed) throw Error('CANCELLED');
            const requestId = randomUUID();
            const abort = () => void worker.request('cancel', { requestId }).catch(() => {});
            res.once('close', abort);
            try {
                return await worker.request(method, params, requestId);
            } finally {
                res.off('close', abort);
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
                let reply;
                if (call.method === 'openView') {
                    const target = snapshot().manifest.workspace.views.find(v => (v.builtin || v.id) === call.params.view);
                    if (!target) throw Error('INVALID_VIEW');
                    if (target.path && call.params.params) {
                        states.set(target.id, viewStateSchema.parse({ ...states.get(target.id), ...call.params.params }));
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
            }).end(html);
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
        publish({ manifest, update }) {
            const next = JSON.stringify(manifest);
            if (identity !== next) {
                restart();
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
