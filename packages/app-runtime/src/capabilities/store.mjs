import { maxInput, requireOk, size } from '../limits.mjs';
export function createDevelopmentStore() {
    const items = new Map();
    const store = async (method, [key, value, options]) => {
        const id = method.split('.')[0] + ':' + key;
        const now = Date.now();
        for (const [name, item] of items) if (item.expiry <= now) items.delete(name);
        const current = items.get(id) ?? { version: 0, value: null };
        if (method === 'kv.list') return [...items.keys()].filter(k => k.startsWith('kv:' + (key ?? ''))).map(k => k.slice(3));
        requireOk(typeof key === 'string' && key.length > 0 && key.length <= 256, 'INVALID_REQUEST');
        if (method === 'kv.get') return current.value;
        if (method === 'config.get') return current;
        if (method === 'kv.delete') {
            items.delete(id);
            return null;
        }
        requireOk(method === 'config.set' || method === 'kv.set');
        const shared = method === 'config.set';
        if (shared) requireOk(current.version === options?.expectedVersion, 'CONFLICT');
        const item = { value, version: current.version + 1, ...(!shared && options?.ttlMs ? { expiry: now + options.ttlMs } : {}) };
        const bytes = [...items].reduce((n, [k, v]) => (k !== id && k.startsWith(shared ? 'config:' : 'kv:') ? n + size(v) : n), 0);
        requireOk(size(value) <= 262144 && bytes + size(item) <= (shared ? 1 : 10) * maxInput, 'QUOTA_EXCEEDED');
        items.set(id, item);
        return shared ? item : null;
    };
    return Object.assign(store, { snapshot: () => Object.fromEntries(Array.from(items).filter(([, v]) => !v.expiry || v.expiry > Date.now())) });
}
