import type { ConnectionCall, AppQuery, AppAggregate, AppPage, AppTop, AppBuckets, AppViewConfig, AppFilter, FieldPath, ConnectionAppView, TableRef } from '@dory/app-protocol';
export type { AppQuery, AppAggregate, AppPage, AppTop, AppBuckets, AppViewConfig, AppFilter, FieldPath, ConnectionAppView, TableRef } from '@dory/app-protocol';
import { createThemeBinding, parseThemeTokens, type Theme, type ThemeTokens } from './theme.js';

export { THEME_TOKEN_NAMES, parseThemeTokens, type Theme, type ThemeTokens } from './theme.js';

type ThemeListener = (theme: Theme, themeTokens?: ThemeTokens) => void;
export type ViewState = Record<string, unknown>;
export interface AppContext {
    canEditViews?: boolean;
    canOpenSql?: boolean;
    driver?: string;
    connectionId: string;
    name: string;
    viewId: string;
    theme: Theme;
    themeTokens?: ThemeTokens;
    locale: string;
    state: ViewState;
    mode: 'full' | 'composed';
}
export interface Column {
    name: string;
    type: string;
    nullable?: boolean;
}
export interface ScanRequest {
    table: string;
    offset?: number;
    limit?: number;
    columns?: string[];
}
export interface ScanResult {
    rows: Record<string, unknown>[];
    hasMore: boolean;
    nextOffset: number;
    total?: number;
}
export interface ViewRequest {
    view: string;
    params?: Record<string, unknown>;
}
export interface RequestOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
}
export interface DoryApp {
    ready(options?: RequestOptions): Promise<void>;
    getContext(options?: RequestOptions): Promise<AppContext>;
    catalog: {
        listDatabases(options?: RequestOptions): Promise<Omit<TableRef, 'table'>[]>;
        listTables(input: Omit<TableRef, 'table'>, options?: RequestOptions): Promise<string[]>;
        preview(input: TableRef, options?: RequestOptions): Promise<Record<string, unknown>[]>;
        listTables(options?: RequestOptions): Promise<string[]>;
        describeTable(table: string | TableRef, options?: RequestOptions): Promise<Column[]>;
    };
    data: {
        query(input: AppQuery, options?: RequestOptions): Promise<AppPage>;
        aggregate(input: AppAggregate, options?: RequestOptions): Promise<AppBuckets | AppTop>;
        explainQuery(input: AppQuery, options?: RequestOptions): Promise<string>;
        scan(input: ScanRequest, options?: RequestOptions): Promise<ScanResult>;
    };
    views: {
        list(options?: RequestOptions): Promise<ConnectionAppView[]>;
        create(input: Omit<ConnectionAppView, 'id' | 'version'>, options?: RequestOptions): Promise<ConnectionAppView>;
        update(input: ConnectionAppView, options?: RequestOptions): Promise<ConnectionAppView>;
        remove(input: Pick<ConnectionAppView, 'id' | 'version'>, options?: RequestOptions): Promise<void>;
    };
    driver: {
        invoke<T = unknown>(method: string, args: Record<string, unknown>, options?: RequestOptions): Promise<T>;
    };
    workspace: {
        openView(input: ViewRequest, options?: RequestOptions): Promise<void>;
        openSqlConsole(input: AppQuery, options?: RequestOptions): Promise<void>;
        getViewState(viewId: string, options?: RequestOptions): Promise<ViewState>;
        saveViewState(state: ViewState, options?: RequestOptions & { viewId?: string }): Promise<void>;
    };
    onThemeChange(listener: ThemeListener): () => void;
    dispose(): void;
}

type Reply = { id: string; result?: unknown; error?: string };
type Method = ConnectionCall['method'] | 'ready' | 'getContext' | 'listTables' | 'describeTable' | 'scan' | 'invoke' | 'openView' | 'saveViewState';

function isDesktopOrigin(origin: string) {
    const match = /^http:\/\/(?:localhost|127\.0\.0\.1):([1-9]\d{0,4})$/.exec(origin);
    return match && Number(match[1]) <= 65535;
}

function timeoutError() {
    return new DOMException('The Dory host did not respond in time.', 'TimeoutError');
}

function connect({ signal, timeoutMs = 10000, hostApi = 1 }: RequestOptions & { hostApi?: 1 | 2 }): Promise<MessagePort> {
    return new Promise((resolve, reject) => {
        if (typeof window === 'undefined' || window.parent === window) throw new Error('Dory apps must run inside a workspace frame.');
        signal?.throwIfAborted();
        // A web app has an opaque origin. Send a fresh channel only to the exact
        // origin that served this package. No parent-to-frame wildcard messages.
        if (window.location?.pathname.startsWith('/dory-app/')) {
            const url = new URL(window.location.href);
            const nonce = new URLSearchParams(url.hash.slice(1)).get('dory-nonce');
            if (!/^https?:$/.test(url.protocol) || !nonce || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error('Invalid workspace frame.');
            const { port1, port2 } = new MessageChannel();
            window.parent.postMessage({ type: 'dory:hello', hostApi, nonce }, url.origin, [port2]);
            resolve(port1);
            return;
        }
        const timer = setTimeout(() => fail(timeoutError()), timeoutMs);
        const abort = () => fail(signal?.reason);
        function cleanup() {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
            signal?.removeEventListener('abort', abort);
        }
        function fail(error: unknown) {
            cleanup();
            reject(error);
        }
        function receive(event: MessageEvent) {
            if (event.source !== window.parent || !isDesktopOrigin(event.origin)) return;
            if (event.data?.type !== 'dory:connect' || event.data.hostApi !== hostApi || event.ports.length !== 1) return;
            cleanup();
            resolve(event.ports[0]);
        }
        signal?.addEventListener('abort', abort, { once: true });
        window.addEventListener('message', receive);
        try {
            // Only the empty greeting goes to '*'. No user data leaves the dedicated port.
            window.parent.postMessage({ type: 'dory:hello', hostApi }, '*');
        } catch (error) {
            fail(error);
        }
    });
}

export async function createDoryApp(options: RequestOptions & { hostApi?: 1 | 2 } = {}): Promise<DoryApp> {
    const port = await connect(options);
    const pending = new Map<string, (reply: Reply) => void>();
    const listeners = new Set<ThemeListener>();
    const applyTheme = createThemeBinding();
    let nextId = 0;
    let closed = false;

    function request<T>(method: Method, params: object, { signal, timeoutMs = 30000 }: RequestOptions = {}): Promise<T> {
        return new Promise((resolve, reject) => {
            if (closed) throw new Error('Dory app connection closed.');
            signal?.throwIfAborted();
            const id = String(++nextId);
            const timer = setTimeout(() => cancel(timeoutError()), timeoutMs);
            const abort = () => cancel(signal?.reason);
            function cleanup() {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                pending.delete(id);
            }
            function cancel(error: unknown) {
                cleanup();
                reject(error);
                port.postMessage({ type: 'cancel', id });
            }
            pending.set(id, reply => {
                cleanup();
                if (typeof reply.error === 'string') reject(new Error(reply.error));
                else resolve(reply.result as T);
            });
            signal?.addEventListener('abort', abort, { once: true });
            try {
                port.postMessage({ id, method, params });
            } catch (error) {
                cleanup();
                reject(error);
            }
        });
    }

    function dispose() {
        if (closed) return;
        closed = true;
        window.removeEventListener('pagehide', dispose);
        port.removeEventListener('close', dispose);
        port.onmessage = null;
        port.onmessageerror = null;
        for (const [id, finish] of pending) {
            port.postMessage({ type: 'cancel', id });
            finish({ id, error: 'Dory app connection closed.' });
        }
        listeners.clear();
        applyTheme({});
        port.close();
    }

    port.onmessage = ({ data }) => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'theme' && (data.theme === 'light' || data.theme === 'dark')) {
            const tokens = parseThemeTokens(data.themeTokens);
            if (tokens) applyTheme(tokens);
            for (const listener of listeners) listener(data.theme, tokens);
        } else if (typeof data.id === 'string') {
            pending.get(data.id)?.(data);
        }
    };
    port.onmessageerror = dispose;
    port.addEventListener('close', dispose);
    window.addEventListener('pagehide', dispose, { once: true });

    return {
        ready: options => request('ready', {}, options),
        async getContext(options) {
            const context = await request<AppContext>('getContext', {}, options);
            if (context.themeTokens === undefined) return context;
            const themeTokens = parseThemeTokens(context.themeTokens);
            if (!closed && themeTokens) applyTheme(themeTokens);
            return { ...context, themeTokens };
        },
        catalog: {
            listDatabases: options => request('listDatabases', {}, options),
            listTables(input?: RequestOptions | Omit<TableRef, 'table'>, options?: RequestOptions) {
                return input && 'database' in input ? request<string[]>('listTables', input, options) : request<string[]>('listTables', {}, input);
            },
            describeTable: (table, options) => request('describeTable', typeof table === 'string' ? { table } : table, options),
            preview: (input, options) => request('preview', input, options),
        },
        data: {
            query: (input, options) => request('query', input, options),
            aggregate: (input, options) => request('aggregate', input, options),
            explainQuery: (input, options) => request('explainQuery', input, options),
            scan: (input, options) => request('scan', input, options),
        },
        views: {
            list: options => request('listViews', {}, options),
            create: (input, options) => request('createView', input, options),
            update: (input, options) => request('updateView', input, options),
            remove: (input, options) => request('removeView', input, options),
        },
        driver: {
            invoke: (method, args, options) => request('invoke', { method, args }, options),
        },
        workspace: {
            openView: (input, options) => request('openView', input, options),
            openSqlConsole: (input, options) => request('openSqlConsole', input, options),
            getViewState: (viewId, options) => request('getViewState', { viewId }, options),
            saveViewState: (state, options) => request('saveViewState', options?.viewId ? { state, viewId: options.viewId } : { state }, options),
        },
        onThemeChange(listener) {
            if (closed) throw new Error('Dory app connection closed.');
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        dispose,
    };
}
