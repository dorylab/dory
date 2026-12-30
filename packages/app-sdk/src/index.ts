import type {
    APP_API_VERSION,
    MutationCommand,
    MutationResponse,
    TaskCommand,
    TaskResponse,
    AiAuthorization,
    ResultSet,
    BackendAvailability,
    AppType,
    AppCapability,
    AppView,
    ConnectionCall,
    AppQuery,
    AppAggregate,
    AppPage,
    AppTop,
    AppBuckets,
    AppViewConfig,
    AppFilter,
    FieldPath,
    ConnectionAppView,
    TableRef,
} from '@getdory/app-protocol';
export type {
    AiAuthorization,
    AiEmbed,
    AiRerank,
    RetrievalModel,
    AiPermission,
    ResultSet,
    AppType,
    AppCapability,
    AppQuery,
    AppAggregate,
    AppPage,
    AppTop,
    AppBuckets,
    AppViewConfig,
    AppFilter,
    FieldPath,
    ConnectionAppView,
    TableRef,
} from '@getdory/app-protocol';
import { backendClient, type AppContract, type BackendClient, type Reply } from './backend.js';
export type { AppContract, BackendClient, StreamEvent } from './backend.js';
import { createThemeBinding, parseThemeTokens, type Theme, type ThemeTokens } from './theme.js';

export { THEME_TOKEN_NAMES, parseThemeTokens, type Theme, type ThemeTokens } from './theme.js';

// Keep the browser bundle free of protocol validators and pin its supported wire version.
type ConnectOptions = RequestOptions & { apiVersion?: typeof APP_API_VERSION | 2 };

type ThemeListener = (theme: Theme, themeTokens?: ThemeTokens) => void;
export type ViewState = Record<string, unknown>;
export type BuiltinViewId = Extract<AppView, { builtin: string }>['builtin'];
export interface AppContext {
    appId: string;
    appType: AppType;
    connectionId: string;
    connectionName: string;
    driverId: string;
    viewId: string;
    workspaceMode: 'full' | 'composed';
    /** Authorized workspace.openView targets in host order. Empty in standalone preview, omitted by older hosts. */
    availableBuiltinViews?: BuiltinViewId[];
    theme: Theme;
    themeTokens?: ThemeTokens;
    locale: string;
    capabilities: AppCapability[];
    methods: string[];
    backend?: BackendAvailability;
    canSaveResults?: boolean;
}
export interface Column {
    name: string;
    type: string;
    nullable?: boolean;
}
export interface ScanRequest {
    database?: string;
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
export interface StorageOptions extends RequestOptions {
    /** Omit for the current page. Only connection apps can address a named view. */
    viewId?: string;
}
export interface DoryApp<C extends AppContract = AppContract> {
    backend: BackendClient<C>;
    ai: {
        openSettings(options?: RequestOptions): Promise<void>;
        authorize(input: AiAuthorization, options?: RequestOptions): Promise<boolean>;
    };
    app: {
        ready(options?: RequestOptions): Promise<void>;
        getContext(options?: RequestOptions): Promise<AppContext>;
        getTheme(options?: RequestOptions): Promise<Theme>;
        getLocale(options?: RequestOptions): Promise<string>;
        onThemeChange(listener: ThemeListener): () => void;
        dispose(): void;
    };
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
        /** Host-owned, connection-scoped task. The workspace mediates confirmation. */
        task<T extends TaskCommand>(args: T, options?: RequestOptions): Promise<TaskResponse<T>>;
        mutate(change: MutationCommand, options?: RequestOptions): Promise<MutationResponse>;
        invoke<T = unknown>(method: string, args: Record<string, unknown>, options?: RequestOptions): Promise<T>;
    };
    workspace: {
        /** Open the host's save dialog. Resolves on handoff, without exposing the chosen destination. */
        saveResults(input: ResultSet, options?: RequestOptions): Promise<void>;
        openView(input: ViewRequest, options?: RequestOptions): Promise<void>;
        openSqlConsole(input: AppQuery, options?: RequestOptions): Promise<void>;
    };
    storage: {
        get(options?: StorageOptions): Promise<ViewState>;
        set(state: ViewState, options?: StorageOptions): Promise<void>;
    };
}

type Method =
    | ConnectionCall['method']
    | 'ai.openSettings'
    | 'ai.authorize'
    | 'ready'
    | 'getContext'
    | 'listTables'
    | 'describeTable'
    | 'scan'
    | 'invoke'
    | 'pluginTask'
    | 'openView'
    | 'saveResults'
    | 'saveViewState';

function isDesktopOrigin(origin: string) {
    const match = /^http:\/\/(?:localhost|127\.0\.0\.1):([1-9]\d{0,4})$/.exec(origin);
    return match && Number(match[1]) <= 65535;
}

function timeoutError() {
    return new DOMException('The Dory host did not respond in time.', 'TimeoutError');
}

function connect({ signal, timeoutMs = 10000, apiVersion = 1 }: ConnectOptions): Promise<MessagePort> {
    return new Promise((resolve, reject) => {
        if (typeof window === 'undefined' || window.parent === window) throw new Error('Dory apps must run inside a workspace frame.');
        signal?.throwIfAborted();
        // A web app has an opaque origin. Send a fresh channel only to the exact
        // origin that served this package. No parent-to-frame wildcard messages.
        const preview = /^\/__dory-preview\/[a-f0-9-]{36}\//.test(window.location?.pathname);
        if (preview || window.location?.pathname.startsWith('/dory-app/')) {
            const url = new URL(window.location.href);
            const params = new URLSearchParams(url.hash.slice(1));
            const nonce = params.get('dory-nonce');
            const origin = preview ? params.get('dory-parent') : url.origin;
            if (!origin || (preview && ![url.origin, origin].every(value => value.startsWith('http://127.0.0.1:') && isDesktopOrigin(value))))
                throw new Error('Invalid preview origin.');
            if (!/^https?:$/.test(url.protocol) || !nonce || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error('Invalid workspace frame.');
            const { port1, port2 } = new MessageChannel();
            window.parent.postMessage({ type: 'dory:hello', apiVersion, nonce }, origin, [port2]);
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
            if (event.data?.type !== 'dory:connect' || event.data.apiVersion !== apiVersion || event.ports.length !== 1) return;
            cleanup();
            resolve(event.ports[0]);
        }
        signal?.addEventListener('abort', abort, { once: true });
        window.addEventListener('message', receive);
        try {
            // Only the empty greeting goes to '*'. No user data leaves the dedicated port.
            window.parent.postMessage({ type: 'dory:hello', apiVersion }, '*');
        } catch (error) {
            fail(error);
        }
    });
}

export async function createDoryApp<C extends AppContract = AppContract>(options: ConnectOptions = {}): Promise<DoryApp<C>> {
    const port = await connect(options);
    const pending = new Map<string, (reply: Reply) => void>();
    const listeners = new Set<ThemeListener>();
    const applyTheme = createThemeBinding();
    let theme: Theme | undefined;
    let locale: string | undefined;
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
            theme = data.theme;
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

    async function getContext(options?: RequestOptions) {
        const context = await request<AppContext>('getContext', {}, options);
        theme = context.theme;
        locale = context.locale;
        if (context.themeTokens === undefined) return context;
        const themeTokens = parseThemeTokens(context.themeTokens);
        if (!closed && themeTokens) applyTheme(themeTokens);
        return { ...context, themeTokens };
    }

    function storageKey(options?: StorageOptions) {
        return options?.viewId === undefined ? {} : { viewId: options.viewId };
    }

    return {
        app: {
            ready: options => request('ready', {}, options),
            getContext,
            async getTheme(options) {
                options?.signal?.throwIfAborted();
                if (closed) throw new Error('Dory app connection closed.');
                return theme ?? (await getContext(options)).theme;
            },
            async getLocale(options) {
                options?.signal?.throwIfAborted();
                if (closed) throw new Error('Dory app connection closed.');
                return locale ?? (await getContext(options)).locale;
            },
            onThemeChange(listener) {
                if (closed) throw new Error('Dory app connection closed.');
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
            dispose,
        },
        ai: {
            openSettings: options => request('ai.openSettings', {}, options),
            authorize: (input, options) => request('ai.authorize', input, { timeoutMs: 120000, ...options }),
        },
        backend: backendClient<C>(port, pending, () => {
            if (closed) throw new Error('Dory app connection closed.');
            return String(++nextId);
        }),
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
            task: (args, options) => request('pluginTask', args, options),
            mutate: (change, options) => request('pluginTask', { op: 'change', change }, options),
            invoke: (method, args, options) => request('invoke', { method, args }, options),
        },
        workspace: {
            saveResults: (input, options) => request('saveResults', input, options),
            openView: (input, options) => request('openView', input, options),
            openSqlConsole: (input, options) => request('openSqlConsole', input, options),
        },
        storage: {
            get: options => request('getViewState', storageKey(options), options),
            set: (state, options) => request('saveViewState', { state, ...storageKey(options) }, options),
        },
    };
}
