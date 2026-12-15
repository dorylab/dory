// Executed by the local preview parent. The app lives in an opaque sandbox
// and receives a one-time channel using the same handshake as self-hosted Dory.
const frame = document.querySelector('iframe');
const alert = document.querySelector('output');
const menu = document.querySelector('select');
let nonce, port;
let revision = 0;
const pending = new Map();

async function request(input, signal) {
    const response = await fetch('/_kit/call', {
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dory-Session': location.pathname.split('/').pop() },
        body: JSON.stringify({ ...input, viewId: menu.value }),
    });
    const reply = await response.json();
    if (reply.openView) {
        if (reply.openView.startsWith('dory.')) alert.textContent = 'Open in Dory Desktop to use built-in views.';
        else {
            menu.value = reply.openView;
            reload();
        }
    }
    return reply;
}
function reload() {
    port?.close();
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    nonce = crypto.randomUUID();
    // A new fragment alone would reuse the old document and its stale SDK port.
    frame.src = '/dory-app' + menu.selectedOptions[0].dataset.path + '?revision=' + ++revision + '#dory-nonce=' + nonce;
}
function load(views) {
    const previous = menu.value;
    menu.replaceChildren(
        ...views.map(({ id, title, path }) => {
            const option = new Option(title, id);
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
        const controller = new AbortController();
        pending.set(data.id, controller);
        try {
            channel.postMessage({ id: data.id, ...(await request(data, controller.signal)) });
        } catch {
            if (!controller.signal.aborted) channel.postMessage({ id: data.id, error: 'PREVIEW_UNAVAILABLE' });
        } finally {
            if (pending.get(data.id) === controller) pending.delete(data.id);
        }
    };
});
menu.onchange = reload;
document.querySelector('button').onclick = reload;
const events = new EventSource(location.pathname + '/events');
events.onmessage = ({ data }) => {
    const { update, views, error } = JSON.parse(data);
    alert.textContent = error ?? '';
    if (views) load(views);
    else if (update) frame.contentWindow.postMessage(update, '*');
};
events.onerror = () => {
    alert.textContent = 'Disconnected. Run npm run preview again.';
};
