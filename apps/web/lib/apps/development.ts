import type { AppViewConfig, DesktopDevBridge, DevEvent, DevProject, DriverCall, TableRef, ConnectionCall } from '@getdory/app-protocol';

export type PageBridge = Pick<DesktopDevBridge, 'backendCall' | 'call' | 'connectionCall' | 'getState' | 'setState' | 'cancel'>;
export type DevRequest = {
    id: string;
    method: string;
    status: 'pending' | 'success' | 'error' | 'cancelled';
    duration?: number;
    rows?: number;
    code?: string;
};

export function declaredFeatures({ manifest }: DevProject) {
    return manifest.type === 'datasource' ? [...manifest.driver.capabilities, ...manifest.driver.methods] : manifest.permissions;
}

export function devPath(organization: string, id: string, viewId: string) {
    return '/' + encodeURIComponent(organization) + '/apps/dev/' + encodeURIComponent(id) + '/' + encodeURIComponent(viewId);
}

// Hot changes do not rotate the development session or refetch the project list.
// Clear only the corresponding project's build error after a newer successful build.
export function applyHotUpdate(projects: DevProject[], event: Extract<DevEvent, { type: 'hot' }>) {
    return projects.map(item =>
        item.id === event.id && item.status === 'ready' && event.revision > item.revision ? { ...item, ...event.diagnostics, revision: event.revision, error: undefined } : item,
    );
}

export function frameDiagnostic(source: Window | null | undefined, origin: string, event: Pick<MessageEvent, 'source' | 'origin' | 'data'>) {
    if (!source || event.source !== source || event.origin !== origin) return;
    if (event.data?.type === 'dory:dev-error' && typeof event.data.message === 'string') return event.data.message.slice(0, 4096);
}

function countRows(result: unknown) {
    if (Array.isArray(result)) return result.length;
    if (result && typeof result === 'object') {
        for (const [name, list] of Object.entries(result)) {
            if (['rows', 'buckets', 'values'].includes(name) && Array.isArray(list)) return list.length;
        }
    }
}

// Deliberately omit arguments, SQL, paths, values and exception messages from the transcript.
export function inspectCalls(bridge: PageBridge, emit: (request: DevRequest) => void): PageBridge {
    const pending = new Map<string, { method: string; start: number }>();
    function finish(id: string, status: DevRequest['status'], rows?: number, code?: string) {
        const item = pending.get(id);
        if (!item) return;
        pending.delete(id);
        emit({ id, method: item.method, duration: Math.round(performance.now() - item.start), status, rows, code });
    }
    async function trace<T>(id: string, method: string, run: () => Promise<T>) {
        pending.set(id, { method, start: performance.now() });
        emit({ id, method, status: 'pending' });
        try {
            const result = await run();
            finish(id, 'success', method.startsWith('storage.') ? undefined : countRows(result));
            return result;
        } catch (error) {
            finish(id, 'error', undefined, String(error).match(/\b[A-Z][A-Z_]{2,60}$/)?.[0] ?? 'REQUEST_FAILED');
            throw error;
        }
    }
    const methods: Record<ConnectionCall['method'] | DriverCall['method'], string> = {
        listTables: 'catalog.listTables',
        describeTable: 'catalog.describeTable',
        listDatabases: 'catalog.listDatabases',
        preview: 'catalog.preview',
        scan: 'data.scan',
        invoke: 'driver.invoke',
        executeSql: 'sql.execute',
        query: 'data.query',
        insert: 'data.insert',
        update: 'data.update',
        delete: 'data.delete',
        aggregate: 'data.aggregate',
        explainQuery: 'data.explainQuery',
        listViews: 'views.list',
        createView: 'views.create',
        updateView: 'views.update',
        removeView: 'views.remove',
        saveViewState: 'storage.set',
        getViewState: 'storage.get',
        openSqlConsole: 'workspace.openSqlConsole',
    };
    return {
        backendCall: bridge.backendCall ? (sid, id, call, event) => trace(id, 'backend.' + call.method, () => bridge.backendCall!(sid, id, call, event)) : undefined,
        call: (sid, id, call) => trace(id, methods[call.method], () => bridge.call(sid, id, call)),
        connectionCall: (sid, id, call) => trace(id, methods[call.method], () => bridge.connectionCall(sid, id, call)),
        getState: (sid, page) => trace(crypto.randomUUID(), 'storage.get', () => bridge.getState(sid, page)),
        setState: (sid, page, state) => trace(crypto.randomUUID(), 'storage.set', () => bridge.setState(sid, page, state)),
        cancel(sid, id) {
            finish(id, 'cancelled');
            return bridge.cancel(sid, id);
        },
    };
}

export function mergeRequest(log: DevRequest[], next: DevRequest) {
    const index = log.findIndex(item => item.id === next.id);
    if (index < 0) return [next, ...log].slice(0, 200);
    return log.map((item, i) => (i === index ? next : item));
}

export type DevColumn = { columnName: string; columnType?: string | null };
export type DevTable = { name: string; schema?: string | null };

export function sourceFor(database: string, row: DevTable): TableRef {
    const { schema, name: value } = row;
    // The metadata API qualifies non-default DuckDB names only. Literal dots in other names must survive.
    return {
        database,
        schema: schema ?? undefined,
        table: schema && schema !== 'main' && value.startsWith(schema + '.') ? value.slice(schema.length + 1) : value,
    };
}

export function suggestFields(columns: DevColumn[]): Partial<AppViewConfig> {
    const find = (...names: string[]) => names.map(name => columns.find(item => item.columnName.toLowerCase() === name)?.columnName).find(Boolean);
    const attributes = columns.filter(item => /^(attributes|resource_attributes)$/i.test(item.columnName)).map(item => item.columnName);
    return {
        timeField: find('timestamp', 'event_time', 'observed', 'time', 'ts') ?? columns.find(item => /date|time/i.test(item.columnType ?? ''))?.columnName,
        message: find('message', 'body', 'log'),
        severity: find('severity_text', 'severity', 'level'),
        service: find('service_name', 'service'),
        traceId: find('trace_id', 'traceid'),
        spanId: find('span_id', 'spanid'),
        uniqueId: find('event_id', 'id'),
        host: find('hostname', 'host'),
        timeUnit: 'native',
        attributes,
    };
}
