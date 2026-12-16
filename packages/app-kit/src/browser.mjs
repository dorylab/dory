// Executed by the local preview parent. The app lives in an opaque sandbox
// and receives a one-time channel using the same handshake as self-hosted Dory.
const frame = document.querySelector('iframe');
const alert = document.querySelector('output');
const menu = document.querySelector('#page');
const language = document.querySelector('#locale');
const refresh = document.querySelector('button');
const token = document.querySelector('meta[name="dory-session"]').content;
const messages = {
    en: {
        caption: 'Browser preview · Sample data',
        page: 'Page',
        language: 'Language',
        reload: 'Reload',
        builtin: 'Open in Dory Desktop to use built-in views.',
        disconnected: 'Disconnected. Run npm run preview again.',
        driverStopped: 'Sample driver stopped. Save a change to restart.',
    },
    zh: {
        caption: '浏览器预览 · 示例数据',
        page: '页面',
        language: '语言',
        reload: '重新加载',
        builtin: '请在 Dory Desktop 中打开应用以使用内置视图。',
        disconnected: '连接已断开。请重新运行 npm run preview。',
        driverStopped: '示例驱动已停止。修改并保存文件即可重启。',
    },
    ja: {
        caption: 'ブラウザーでプレビュー · サンプルデータ',
        page: 'ページ',
        language: '言語',
        reload: '再読み込み',
        builtin: '組み込みビューを使うには Dory Desktop でアプリを開いてください。',
        disconnected: '接続が切れました。npm run preview を再実行してください。',
        driverStopped: 'サンプルドライバーが停止しました。変更を保存して再起動してください。',
    },
    es: {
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
}
translate();
let nonce, port, activeTable, appId;
let source = false;
let revision = 0;
const pending = new Map();

function post(input, signal) {
    return fetch('/_kit/call', {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dory-Session': token },
        body: JSON.stringify({ ...input, viewId: menu.value, locale: language.value }),
    });
}

async function request(input, signal) {
    const response = await post(input, signal);
    const reply = await response.json();
    if (signal.aborted) return;
    if (!reply.error) {
        if (input.method === 'getContext') {
            if (appId !== reply.result.appId) activeTable = undefined;
            appId = reply.result.appId;
            source = reply.result.appType === 'datasource';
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
    frame.src = '/dory-app' + menu.selectedOptions[0].dataset.path + '?revision=' + ++revision + '#dory-nonce=' + nonce;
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
    if (data?.type === 'dory:dev-error') {
        alert.textContent = data.message;
        return;
    }
    if (!nonce || data?.type !== 'dory:hello' || data.apiVersion !== 1 || data.nonce !== nonce || ports.length !== 1) return;
    nonce = undefined;
    const channel = (port = ports[0]);
    channel.onmessage = async ({ data }) => {
        if (channel !== port || !data) return;
        if (data.type === 'cancel') return pending.get(data.id)?.abort();
        if (data.type === 'ack') return pending.get(data.id)?.ack?.(data.seq);
        if (pending.has(data.id)) return;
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
refresh.onclick = reload;
language.onchange = () => {
    translate();
    load(pages);
};
const events = new EventSource(location.pathname + '/events');
events.onmessage = ({ data }) => {
    const { update, views, error, driverStopped } = JSON.parse(data);
    alert.textContent = driverStopped ? text.driverStopped : (error ?? '');
    if (views) load(views);
    else if (update) frame.contentWindow.postMessage(update, '*');
};
events.onerror = () => {
    alert.textContent = text.disconnected;
};
