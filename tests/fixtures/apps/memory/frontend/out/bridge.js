// Tiny independent App API client. The test package needs no bundler or installed dependencies.
const statusLine = document.querySelector('[role="status"]');
function report(error) {
    statusLine.textContent = error.message;
}

async function render(port) {
    const pending = new Map();
    function call(method, params = {}) {
        return new Promise((resolve, reject) => {
            const id = crypto.randomUUID();
            pending.set(id, { resolve, reject });
            port.postMessage({ id, method, params });
        });
    }
    port.onmessage = ({ data }) => {
        const entry = pending.get(data?.id);
        if (!entry) return;
        pending.delete(data.id);
        if (data.error) entry.reject(new Error(data.error));
        else entry.resolve(data.result);
    };

    await call('ready');
    const [table] = await call('listTables');
    const pinned = await call('invoke', { method: 'countPinned', args: { table } });
    statusLine.textContent = `${pinned} pinned notes`;
    const list = document.querySelector('ol');
    if (list) {
        const page = await call('scan', { table, offset: 0, limit: 50 });
        for (const row of page.rows) {
            const item = document.createElement('li');
            item.textContent = row.id;
            list.append(item);
        }
    }
    for (const button of document.querySelectorAll('[data-view]')) {
        button.disabled = false;
        button.onclick = () => call('openView', { view: button.dataset.view, params: { table } }).catch(report);
    }
}

function handshake(event) {
    if (event.source !== window.parent || !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(event.origin)) return;
    if (event.data?.type !== 'dory:connect' || event.data.apiVersion !== 1 || event.ports.length !== 1) return;
    window.removeEventListener('message', handshake);
    render(event.ports[0]).catch(report);
}
window.addEventListener('message', handshake);
window.parent.postMessage({ type: 'dory:hello', apiVersion: 1 }, '*');
