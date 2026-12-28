import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { MAX_MESSAGE, viewStateSchema, connectionCall, localizedViewTitle } from '@getdory/app-protocol';
import { sampleDirectory, launchDriver } from './driver.mjs';
import { nativePreview } from './native-preview.mjs';
import { previewBackend } from './preview-backend.mjs';
import { sampleRemoteDriver, sampleSource } from './sample.mjs';
import { snapshotFeatures, querySnapshotSql } from '../dist/snapshot-sql.mjs';

const sampleNames = { en: 'Sample Events', zh: '示例事件', ja: 'サンプルイベント', es: 'Eventos de ejemplo' };
const locales = Object.keys(sampleNames);
const html = (locale, token, base) => `<!DOCTYPE html>
<html lang="${locale}"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="dory-session" content="${token}">
<meta name="dory-preview" content="${base}">
<title>Dory</title>
<style>
body { display:grid; margin:0; height:100dvh; grid-template-rows:auto auto minmax(0,1fr) auto; font:14px system-ui }
nav { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 16px; border-bottom:1px solid color-mix(in srgb,CanvasText 14%,transparent) }
#caption { margin-inline-end:auto; color:color-mix(in srgb,CanvasText 70%,transparent) }
button,select { font:inherit; font-size:13px; color:inherit; padding:6px 8px; border:1px solid color-mix(in srgb,CanvasText 20%,transparent); border-radius:6px; background:Canvas; cursor:pointer; max-width:100% }
button:hover,select:hover { background:ButtonFace }
output { white-space:pre-wrap; font-family:monospace; max-height:35vh; overflow:auto; background:Mark; color:MarkText }
#inspector { border-top:1px solid color-mix(in srgb,CanvasText 14%,transparent); padding:8px 16px; font-size:13px; max-height:36vh; overflow:auto }
summary { cursor:pointer; font-weight:500 }
#inspector section { display:grid; grid-template-columns:minmax(16rem,1fr) 2fr; gap:16px; padding-top:8px }
#calls > div { display:flex; gap:12px; padding:4px 0; align-items:baseline }
#calls span { white-space:pre-wrap; overflow-wrap:anywhere }
#calls button { padding:2px 6px }
pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:20vh; overflow:auto }
#explorer { padding:16px; overflow:auto }
#explorer label { display:inline-flex; align-items:center; gap:8px; margin:0 12px 16px 0 }
#explorer table { border-collapse:collapse; width:100% }
#explorer th, #explorer td { text-align:start; padding:8px; border-bottom:1px solid color-mix(in srgb,CanvasText 14%,transparent); vertical-align:top; overflow-wrap:anywhere }
#explorer th { background:ButtonFace }
#explorer small { display:block; margin-top:4px; font-weight:400 }
iframe { border:0; height:100%; width:100% }
</style></head><body>
<nav><strong>Dory</strong><span id="caption"></span>
<select id="page"></select>
<select id="locale">
<option value="en" lang="en">English</option><option value="zh" lang="zh">简体中文</option>
<option value="ja" lang="ja">日本語</option><option value="es" lang="es">Español</option>
</select>
<select id="theme"><option value="light"></option><option value="dark"></option></select>
<button id="reload" disabled></button></nav>
<output role="alert"></output><iframe title="App" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<main id="explorer" hidden></main>
<details id="inspector">
<summary></summary>
<section>
<div><code id="permissions"></code><details id="contract"><summary></summary><pre></pre></details></div>
<div id="calls" role="log"></div>
</section></details>
<script type="module" src="/_kit/browser.mjs"></script></body></html>`;

export async function createPreview({ root, snapshot, locale = 'en', emit, remoteConfig }) {
    const token = randomUUID();
    const path = '/_kit/' + randomUUID();
    const initialLocale = locales.includes(locale) ? locale : 'en';
    const script = await readFile(new URL('../dist/browser.mjs', import.meta.url));
    const clients = new Set();
    const states = new Map();
    let adapter, driver, opened;
    const explorer = snapshot().manifest.workspace.views.every(view => view.builtin);
    const views = () => {
        const { workspace } = snapshot().manifest;
        if (explorer) return [{ id: workspace.defaultView, path: '', titles: Object.fromEntries(locales.map(lang => [lang, 'Explorer'])) }];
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
    const buildInfo = () => {
        const { manifest, revision, buildDurationMs, backend } = snapshot();
        return {
            revision,
            buildDurationMs,
            permissions: manifest.permissions ?? manifest.driver?.capabilities ?? [],
            contract: backend?.contract,
            methods: manifest.backend?.methods,
            services: Object.keys(manifest.backend?.services ?? {}),
            runtime: backend?.runtime,
            abiVersion: backend?.abiVersion,
        };
    };
    const backend = previewBackend(snapshot, handle, (event, data) => {
        send({ call: data });
        if (event === 'backend-call') emit?.(event, data);
    });
    let bundle = snapshot().backend?.digest;
    let frontend, origin;
    const restart = () => {
        backend.cancel();
        driver?.close();
        driver = opened = undefined;
    };
    async function handle({ viewId, method, params, locale: requested, theme }, res, signal) {
        const { manifest } = snapshot();
        if (explorer) {
            if (viewId !== manifest.workspace.defaultView) throw Error('INVALID_VIEW');
            if (!['listDatabases', 'listTables', 'describeTable', 'scan'].includes(method)) throw Error('FORBIDDEN');
        } else if (!manifest.workspace.views.some(view => view.path && view.id === viewId)) throw Error('INVALID_VIEW');
        if (method === 'ready' || method === 'ai.openSettings') return;
        if (method === 'ai.authorize') {
            const context = await handle({ viewId, method: 'getContext' }, res);
            return backend.authorizeAi(viewId, context.backend?.ai, params);
        }
        const source = manifest.type === 'datasource';
        if (method === 'getViewState' || method === 'saveViewState') {
            const stateId = connectionCall.parse({ method, params }).params.viewId ?? viewId;
            if (source && params.viewId) throw Error('INVALID_VIEW');
            if (method === 'getViewState') return states.get(stateId) ?? {};
            if (!states.has(stateId) && states.size >= 128) throw Error('APP_BUSY');
            states.set(stateId, params.state);
            return;
        }
        if (source && !['getContext', 'listDatabases', 'listTables', 'describeTable', 'scan', 'invoke'].includes(method)) throw Error('FORBIDDEN');
        if (source && !driver) {
            driver =
                manifest.driver.fields[0].kind === 'remote' && !remoteConfig
                    ? sampleRemoteDriver(manifest.driver)
                    : launchDriver(
                          root,
                          manifest.driver,
                          sampleDirectory(root),
                          () => {
                              send({ driverStopped: true });
                              restart();
                          },
                          remoteConfig,
                      );
            opened = driver.request('open');
        }
        if (method === 'getContext') {
            const language = locales.includes(requested) ? requested : initialLocale;
            const features = source
                ? snapshotFeatures(await opened)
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
                availableBuiltinViews: [],
                connectionName: source ? manifest.name : sampleNames[language],
                driverId: source ? manifest.driver.id : manifest.target.drivers.includes('duckdb') ? 'duckdb' : manifest.target.drivers[0],
                theme: theme === 'dark' ? 'dark' : 'light',
                locale: language,
                ...features,
            });
        }
        if (source) {
            const worker = driver;
            await opened;
            signal?.throwIfAborted();
            if (res.destroyed) throw Error('CANCELLED');
            if (method === 'invoke' && params.method === 'querySnapshotSql') {
                const controller = new AbortController();
                const cancel = () => controller.abort();
                res.once('close', cancel);
                try {
                    return await querySnapshotSql(
                        snapshotFeatures(await opened),
                        params.args,
                        (args, pageSignal) => handle({ viewId, method: 'invoke', params: { method: 'snapshotSqlPage', args } }, res, pageSignal),
                        signal ?? controller.signal,
                    );
                } finally {
                    res.off('close', cancel);
                }
            }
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
        if (!frontend || 'http://' + req.headers.host !== origin || !URL.canParse(req.url, origin)) return deny();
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
                if (call.method === 'cancelBackend') {
                    backend.abort(call.requestId);
                    return void res.end('{}');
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
                'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'; frame-src " + frontend.origin,
            }).end(html(initialLocale, token, frontend.base));
        } else if (url.pathname === '/_kit/browser.mjs') {
            res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
        } else if (url.pathname === path + '/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            clients.add(res);
            res.write('data: ' + JSON.stringify({ views: views(), build: buildInfo() }) + '\n\n');
            res.on('close', () => clients.delete(res));
        } else res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    try {
        frontend = explorer ? { origin: "'none'", base: '', close() {}, configure() {} } : await nativePreview(root, origin);
    } catch (error) {
        server.close();
        throw error;
    }
    let identity = JSON.stringify(snapshot().manifest);
    return {
        url: origin + path,
        hmr: explorer ? 'reload' : 'vite',
        configure: frontend.configure,
        publish({ manifest, update, backend: nextBackend }, { navigation = !update, changedDriver } = {}) {
            if (changedDriver) restart();
            if (bundle !== nextBackend?.digest) backend.cancel();
            bundle = nextBackend?.digest;
            const next = JSON.stringify(manifest);
            if (identity !== next) {
                restart();
                backend.cancel(true);
                states.clear();
                adapter = undefined;
                identity = next;
            }
            send({ build: buildInfo(), views: navigation ? views() : undefined });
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
            return frontend.close();
        },
    };
}
