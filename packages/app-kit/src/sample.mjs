import { randomUUID } from 'node:crypto';
import { authorizeCall, commonFeatures, connectionCall } from '@getdory/app-protocol';

const source = { database: 'sample', schema: 'main', table: 'events' };
const config = {
    source,
    timeField: 'timestamp',
    timeUnit: 'native',
    message: 'message',
    severity: 'severity',
    service: 'service',
    traceId: 'trace_id',
    uniqueId: 'id',
    attributes: ['attributes'],
};
const columns = ['id', 'timestamp', 'message', 'severity', 'service', 'trace_id', 'attributes'].map(name => ({
    name,
    type: name === 'timestamp' ? 'TIMESTAMP' : name === 'attributes' ? 'JSON' : 'VARCHAR',
}));

function records(now) {
    return Array.from({ length: 10_000 }, (_, index) => {
        const time = now - 80 * (index + 1);
        const severity = index % 10 === 0 ? 'ERROR' : index % 7 === 0 ? 'WARN' : 'INFO';
        const service = ['orders', 'gateway', 'billing'][index % 3];
        const message = { INFO: 'Request complete', WARN: 'Retry request', ERROR: 'Upstream timeout' }[severity];
        return {
            id: String(100000 - index),
            timestamp: new Date(time).toISOString(),
            __dory_time: String(time) + '000000',
            severity,
            service,
            message: message + ' · #' + (100000 - index),
            trace_id: 'trace-' + Math.floor(index / 30),
            attributes: { 'http.route': '/api/' + service, http: { route: '/nested' }, status: severity === 'ERROR' ? 500 : 200 },
        };
    });
}

function read(row, path) {
    for (const part of path) {
        if (!row || !Object.hasOwn(row, part)) return undefined;
        row = row[part];
    }
    return row;
}

function matches(row, { field, op, value }) {
    const v = read(row, field);
    if (op === 'exists') return v != null;
    if (op === 'notExists') return v == null;
    if (v == null) return false;
    switch (op) {
        case 'gt':
            return Number(v) > Number(value);
        case 'gte':
            return Number(v) >= Number(value);
        case 'lt':
            return Number(v) < Number(value);
        case 'lte':
            return Number(v) <= Number(value);
        case 'in':
            return value.map(String).includes(String(v));
        case 'contains':
        case 'notContains':
            return String(v).toLowerCase().includes(String(value).toLowerCase()) === (op === 'contains');
        default:
            return (op === 'eq') === (String(v) === String(value));
    }
}

// Browser-only adapter. It has no connection to the Desktop RPC endpoint.
export function sampleSource(permissions, now = Date.now()) {
    const views = new Map();
    const id = randomUUID();
    views.set(id, { id, name: 'Sample Events', config, version: 1 });
    const data = records(now);
    return input => {
        const { method, params: p } = connectionCall.parse(input);
        const needed = {
            query: ['data.read'],
            aggregate: ['data.aggregate'],
            explainQuery: ['data.read'],
            listViews: ['schema.read'],
            describeTable: ['schema.read'],
            listDatabases: ['schema.read', 'views.manage'],
            listTables: ['schema.read', 'views.manage'],
            preview: ['schema.read', 'data.read', 'views.manage'],
            createView: ['schema.read', 'views.manage'],
            updateView: ['schema.read', 'views.manage'],
            removeView: ['schema.read', 'views.manage'],
        };
        if (!needed[method]?.every(permission => permissions.includes(permission))) throw Error('FORBIDDEN');
        switch (method) {
            case 'listViews':
                return [...views.values()];
            case 'listDatabases':
                return [{ database: source.database, schema: source.schema }];
            case 'listTables':
                return [source.table];
            case 'describeTable':
                return columns;
            case 'preview':
                return data.slice(0, 3).map(({ __dory_time, ...row }) => row);
            case 'createView': {
                if (views.size >= 128) throw Error('APP_BUSY');
                const view = { ...p, id: randomUUID(), version: 1 };
                views.set(view.id, view);
                return view;
            }
            case 'updateView':
            case 'removeView': {
                if (views.get(p.id)?.version !== p.version) throw Error('CONFLICT');
                if (method === 'removeView') return void views.delete(p.id);
                const view = { ...p, version: p.version + 1 };
                views.set(p.id, view);
                return view;
            }
        }
        const view = views.get(p.viewId);
        if (!view) throw Error('INVALID_VIEW');
        if (method === 'explainQuery') return '-- Browser preview only\nSELECT * FROM sample.main.events LIMIT ' + (p.limit ?? 100);
        const rows = data.filter(row => {
            const time = Date.parse(row.timestamp);
            if (time < p.from || time >= p.to) return false;
            if (p.keyword && !String(row[view.config.message]).toLowerCase().includes(p.keyword.toLowerCase())) return false;
            if (p.anchor) {
                const delta = Number(row.__dory_time) - Number(p.anchor.time) || row.id.localeCompare(p.anchor.id);
                if (p.order === 'asc' ? delta <= 0 : delta >= 0) return false;
            }
            return (p.filters ?? []).every(filter => matches(row, filter));
        });
        if (method === 'query') {
            if (p.order === 'asc') rows.reverse();
            const start = Number(p.cursor ?? '0');
            if (!Number.isSafeInteger(start) || start < 0) throw Error('INVALID_CURSOR');
            const end = start + (p.limit ?? 100);
            const page = rows.slice(start, end);
            const paths = p.columns;
            const selected = paths
                ? page.map(row => ({
                      ...Object.fromEntries(paths.map(path => [path.length === 1 ? path[0] : JSON.stringify(path), read(row, path) ?? null])),
                      __dory_time: row.__dory_time,
                  }))
                : page;
            return { rows: selected, hasMore: end < rows.length, nextCursor: end < rows.length ? String(end) : undefined };
        }
        const counts = new Map();
        if (p.kind === 'top') {
            for (const row of rows) {
                const item = read(row, p.field);
                if (item == null) continue;
                const value = String(item);
                counts.set(value, (counts.get(value) ?? 0) + 1);
            }
            return {
                values: [...counts]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10)
                    .map(([value, count]) => ({ value, count })),
            };
        }
        const intervalMs = p.intervalMs ?? Math.ceil((p.to - p.from) / 80);
        for (const row of rows) {
            const time = p.from + Math.floor((Date.parse(row.timestamp) - p.from) / intervalMs) * intervalMs;
            const level = row[view.config.severity];
            const key = JSON.stringify([time, level]);
            const bucket = counts.get(key) ?? { time, level, count: 0 };
            bucket.count++;
            counts.set(key, bucket);
        }
        return { buckets: [...counts.values()].sort((a, b) => a.time - b.time), intervalMs };
    };
}

// Remote drivers have no sample directory to open. Browser preview can still show
// a working catalog without contacting a database or accepting SQL from the frame.
export function sampleRemoteDriver(declared) {
    const features = commonFeatures(declared, { capabilities: ['catalog.databases', 'catalog.list', 'schema.read', 'data.scan'], methods: [] });
    const data = records(Date.UTC(2026, 0, 1)).slice(0, 20);
    return {
        close() {},
        async request(method, params = {}) {
            if (method === 'open') return features;
            if (method === 'cancel') return;
            const call = authorizeCall(features, { method, params });
            if (call.method === 'listDatabases') return [{ database: source.database }];
            if ('database' in call.params && call.params.database && call.params.database !== source.database) throw Error('INVALID_REQUEST');
            if (call.method === 'listTables') return [source.table];
            if (!('table' in call.params) || call.params.table !== source.table) throw Error('INVALID_REQUEST');
            if (call.method === 'describeTable') return columns;
            if (call.method !== 'scan') throw Error('FORBIDDEN');
            const { offset, limit, columns: projection } = call.params;
            const keys = projection ?? columns.map(column => column.name);
            const rows = data.slice(offset, offset + limit).map(row => Object.fromEntries(keys.map(key => [key, row[key]])));
            return { rows, nextOffset: offset + rows.length, hasMore: offset + rows.length < data.length, total: data.length };
        },
    };
}
