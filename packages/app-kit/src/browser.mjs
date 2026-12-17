// Executed by the local preview parent. The app lives in an opaque sandbox
// and receives a one-time channel using the same handshake as self-hosted Dory.
import { saveTextDownload } from '../../app-protocol/src/download.ts';
const frame = document.querySelector('iframe');
const alert = document.querySelector('output');
const menu = document.querySelector('#page');
const language = document.querySelector('#locale');
const refresh = document.querySelector('#reload');
const theme = document.querySelector('#theme');
const preview = document.querySelector('meta[name="dory-preview"]').content;
const inspector = document.querySelector('#inspector > summary');
const contract = document.querySelector('#contract');
const calls = document.querySelector('#calls');
const token = document.querySelector('meta[name="dory-session"]').content;
const messages = {
    en: {
        inspector: 'Inspector',
        contract: 'Contract',
        permissions: 'Permissions',
        services: 'Services',
        running: 'Running',
        cancel: 'Cancel',
        theme: 'Theme',
        light: 'Light',
        dark: 'Dark',
        caption: 'Browser preview · Sample data',
        page: 'Page',
        language: 'Language',
        reload: 'Reload',
        builtin: 'Open in Dory Desktop to use built-in views.',
        disconnected: 'Disconnected. Run npm run preview again.',
        driverStopped: 'Sample driver stopped. Save a change to restart.',
    },
    zh: {
        inspector: '开发检查器',
        contract: '接口契约',
        permissions: '权限',
        services: '服务',
        running: '运行中',
        cancel: '取消',
        theme: '主题',
        light: '浅色',
        dark: '深色',
        caption: '浏览器预览 · 示例数据',
        page: '页面',
        language: '语言',
        reload: '重新加载',
        builtin: '请在 Dory Desktop 中打开应用以使用内置视图。',
        disconnected: '连接已断开。请重新运行 npm run preview。',
        driverStopped: '示例驱动已停止。修改并保存文件即可重启。',
    },
    ja: {
        inspector: 'インスペクター',
        contract: '契約',
        permissions: '権限',
        services: 'サービス',
        running: '実行中',
        cancel: 'キャンセル',
        theme: 'テーマ',
        light: 'ライト',
        dark: 'ダーク',
        caption: 'ブラウザーでプレビュー · サンプルデータ',
        page: 'ページ',
        language: '言語',
        reload: '再読み込み',
        builtin: '組み込みビューを使うには Dory Desktop でアプリを開いてください。',
        disconnected: '接続が切れました。npm run preview を再実行してください。',
        driverStopped: 'サンプルドライバーが停止しました。変更を保存して再起動してください。',
    },
    es: {
        inspector: 'Inspector',
        contract: 'Contrato',
        permissions: 'Permisos',
        services: 'Servicios',
        running: 'En curso',
        cancel: 'Cancelar',
        theme: 'Tema',
        light: 'Claro',
        dark: 'Oscuro',
        caption: 'Vista previa en el navegador · Datos de ejemplo',
        page: 'Página',
        language: 'Idioma',
        reload: 'Recargar',
        builtin: 'Abre la aplicación en Dory Desktop para usar las vistas integradas.',
        disconnected: 'Se perdió la conexión. Vuelve a ejecutar npm run preview.',
        driverStopped: 'El controlador de ejemplo se detuvo. Guarda un cambio para reiniciarlo.',
    },
};
language.value = document.documentElement.lang;
let text;
let pages = [];
function translate() {
    text = messages[language.value];
    document.documentElement.lang = language.value;
    document.title = 'Dory · ' + text.caption;
    document.querySelector('#caption').textContent = text.caption;
    menu.setAttribute('aria-label', text.page);
    language.setAttribute('aria-label', text.language);
    refresh.textContent = text.reload;
    theme.setAttribute('aria-label', text.theme);
    for (const option of theme.options) option.textContent = text[option.value];
    if (build) describe(build);
}
let build;
function describe(data) {
    build = data;
    inspector.textContent = [
        text.inspector,
        'Vite',
        data.runtime && 'TypeScript / QuickJS ABI ' + data.abiVersion,
        '#' + (data.revision ?? 1),
        Number.isFinite(data.buildDurationMs) && data.buildDurationMs + ' ms',
    ]
        .filter(Boolean)
        .join('  ·  ');
    document.querySelector('#permissions').textContent =
        text.permissions + ' · ' + data.permissions.join(', ') + (data.services.length ? ' · ' + text.services + ' · ' + data.services.join(', ') : '');
    contract.hidden = !data.contract;
    if (!contract.hidden) {
        contract.querySelector('summary').textContent = text.contract + ' · ' + Object.keys(data.methods).join(', ');
        contract.querySelector('pre').textContent = JSON.stringify({ contract: data.contract, methods: data.methods }, null, 2);
    }
}
function showCall(call) {
    // Never expose raw payloads, session tokens, service credentials or SDK inputs.
    const item = document.getElementById(call.requestId) ?? document.createElement('div');
    item.id = call.requestId;
    const name = document.createElement('code');
    name.textContent = '#' + call.revision + ' ' + call.method;
    const details = document.createElement('span');
    details.textContent = [
        call.error,
        call.durationMs == null ? text.running : call.durationMs + ' ms',
        call.memoryBytes && Math.ceil(call.memoryBytes / 1024) + ' KiB',
        call.operations.join(' → '),
    ]
        .filter(Boolean)
        .join(' · ');
    item.replaceChildren(name, details);
    if (call.durationMs == null) {
        const cancel = document.createElement('button');
        cancel.textContent = text.cancel;
        cancel.onclick = () => {
            cancel.disabled = true;
            void post({ method: 'cancelBackend', requestId: call.requestId });
        };
        item.append(cancel);
    }
    calls.prepend(item);
    while (calls.childElementCount > 64) calls.lastElementChild.remove();
}
translate();
let nonce, port, activeTable, appId;
let source = false;
let canDownload = false;
let revision = 0;
const pending = new Map();

function post(input, signal) {
    return fetch('/_kit/call', {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dory-Session': token },
        body: JSON.stringify({ ...input, viewId: menu.value, locale: language.value, theme: theme.value }),
    });
}

async function request(input, signal) {
    if (canDownload && input.method === 'invoke' && input.params?.method === 'downloadFile') {
        try {
            saveTextDownload(input.params.args, language.value);
            return {};
        } catch (error) {
            return { error: error.message === 'CANCELLED' ? 'CANCELLED' : 'INVALID_REQUEST' };
        }
    }
    const response = await post(input, signal);
    const reply = await response.json();
    if (signal.aborted) return;
    if (!reply.error) {
        if (input.method === 'getContext') {
            if (appId !== reply.result.appId) activeTable = undefined;
            appId = reply.result.appId;
            source = reply.result.appType === 'datasource';
            canDownload = source && reply.result.capabilities.includes('data.scan');
            if (canDownload) reply.result.methods = [...new Set([...reply.result.methods, 'downloadFile'])];
        }
        // Mirror Desktop navigation without applying another table's cursor or selected record.
        if (source && input.method === 'getViewState' && activeTable && activeTable !== reply.result?.table) {
            reply.result = { table: activeTable };
        }
        if (source) {
            const table =
                input.method === 'saveViewState'
                    ? input.params.state?.table
                    : input.method === 'getViewState'
                      ? reply.result?.table
                      : reply.openView
                        ? input.params.params?.table
                        : undefined;
            if (typeof table === 'string' && table.length && table.length <= 1024) activeTable = table;
        }
    }
    if (input.method === 'ai.openSettings') alert.textContent = text.builtin;
    if (reply.openView) {
        if (reply.openView.startsWith('dory.')) alert.textContent = text.builtin;
        else {
            menu.value = reply.openView;
            reload();
        }
    }
    return reply;
}
async function backend(input, channel, controller) {
    const { signal } = controller;
    const requestId = crypto.randomUUID();
    const response = await post({ ...input, requestId }, signal);
    if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pendingText = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) throw Error('PREVIEW_UNAVAILABLE');
            pendingText += value;
            const lines = pendingText.split('\n');
            pendingText = lines.pop();
            for (const line of lines) {
                const item = JSON.parse(line);
                if (!item.event) return item;
                const seq = item.event.seq;
                controller.ack = value => {
                    if (value !== seq || signal.aborted) return;
                    controller.ack = undefined;
                    post({ method: 'ack', requestId, seq }, signal).catch(() => controller.abort());
                };
                channel.postMessage({ id: input.id, event: item.event });
            }
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
}

function reload() {
    if (!menu.selectedOptions.length) return;
    alert.textContent = '';
    port?.close();
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    nonce = crypto.randomUUID();
    // A new fragment alone would reuse the old document and its stale SDK port.
    const url = new URL(preview + menu.selectedOptions[0].dataset.path);
    url.searchParams.set('revision', String(++revision));
    url.hash = new URLSearchParams({ 'dory-nonce': nonce, 'dory-parent': location.origin }).toString();
    frame.src = url.href;
}
function load(views) {
    pages = views;
    refresh.disabled = !views.length;
    const previous = menu.value;
    menu.replaceChildren(
        ...views.map(({ id, titles, path }) => {
            const option = new Option(titles[language.value], id);
            option.dataset.path = path;
            return option;
        }),
    );
    if (views.some(view => view.id === previous)) menu.value = previous;
    reload();
}

window.addEventListener('message', event => {
    const { data, ports, origin, source } = event;
    if (source !== frame.contentWindow || origin !== 'null') return;
    if (data?.type === 'dory:reload') return reload();
    if (data?.type === 'dory:dev-error') {
        alert.textContent = data.message;
        return;
    }
    if (!nonce || data?.type !== 'dory:hello' || ![1, 2].includes(data.apiVersion) || data.nonce !== nonce || ports.length !== 1) return;
    nonce = undefined;
    const channel = (port = ports[0]);
    channel.onmessage = async ({ data }) => {
        if (channel !== port || !data) return;
        if (data.type === 'cancel') return pending.get(data.id)?.abort();
        if (data.type === 'ack') return pending.get(data.id)?.ack?.(data.seq);
        if (pending.has(data.id) || data.method === 'cancelBackend' || data.method === 'ack') return;
        const controller = new AbortController();
        pending.set(data.id, controller);
        try {
            const reply = data.method === 'backend' ? await backend(data, channel, controller) : await request(data, controller.signal);
            if (channel === port && !controller.signal.aborted) channel.postMessage({ id: data.id, ...reply });
        } catch {
            if (!controller.signal.aborted) channel.postMessage({ id: data.id, error: 'PREVIEW_UNAVAILABLE' });
        } finally {
            if (pending.get(data.id) === controller) pending.delete(data.id);
        }
    };
});
menu.onchange = reload;
theme.onchange = () => {
    document.documentElement.style.colorScheme = theme.value;
    port?.postMessage({ type: 'theme', theme: theme.value });
};
refresh.onclick = reload;
language.onchange = () => {
    translate();
    load(pages);
};
const events = new EventSource(location.pathname + '/events');
events.onmessage = ({ data }) => {
    const { build, call, views, error, driverStopped } = JSON.parse(data);
    if (call) return showCall(call);
    if (build) describe(build);
    alert.textContent = driverStopped ? text.driverStopped : (error ?? '');
    if (views) load(views);
};
events.onerror = () => {
    alert.textContent = text.disconnected;
};
