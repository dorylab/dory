import { Component, createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createDoryApp, type AppContext, type AppContract, type AppQuery, type DoryApp } from '@getdory/app-sdk';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

import { ErrorState } from './components.js';
import { Loading } from './controls.js';
import { appLocale, LocaleContext, useUiMessages } from './i18n.js';

type Session = { client: DoryApp; context: AppContext };
const SessionContext = createContext<Session | null>(null);

function useSession() {
    const session = useContext(SessionContext);
    if (!session) throw new Error('Render the app inside <DoryProvider>.');
    return session;
}

export function useDory<C extends AppContract = AppContract>() {
    return useSession().client as DoryApp<C>;
}

export function useDoryContext() {
    return useSession().context;
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
    state: { error?: Error } = {};

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    render() {
        if (this.state.error) {
            return <ErrorState error={this.state.error} retry={() => this.setState({ error: undefined })} />;
        }
        return this.props.children;
    }
}

/** Keep this mounted above the editable component tree. Each frame owns its SDK and cache. */
export function DoryProvider({ children, apiVersion = 1 }: { children: ReactNode; apiVersion?: 1 | 2 }) {
    const text = useUiMessages();
    const [session, setSession] = useState<Session>();
    const [error, setError] = useState<Error>();
    const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }));

    const theme = session?.context.theme;
    useEffect(() => {
        if (!theme) return;
        const root = document.documentElement;
        const previous = root.dataset.theme;
        root.dataset.theme = theme;
        return () => {
            if (previous === undefined) delete root.dataset.theme;
            else root.dataset.theme = previous;
        };
    }, [theme]);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let client: DoryApp | undefined;
        async function connect() {
            // StrictMode's first setup and cleanup must not consume the single-use frame handshake.
            await Promise.resolve();
            if (signal.aborted) return;
            const dory = await createDoryApp({ signal, apiVersion });
            if (signal.aborted) return dory.app.dispose();
            client = dory;
            await dory.app.ready({ signal });
            const context = await dory.app.getContext({ signal });
            if (signal.aborted) return;
            setSession({ client: dory, context });
            dory.app.onThemeChange((theme, themeTokens) => {
                setSession({ client: dory, context: { ...context, theme, themeTokens } });
            });
        }
        void connect().catch(reason => {
            if (!signal.aborted) setError(reason instanceof Error ? reason : new Error(String(reason)));
        });
        return () => {
            controller.abort();
            cache.clear();
            client?.app.dispose();
        };
    }, [cache, apiVersion]);

    if (error) return <ErrorState error={error} />;
    if (!session) return <Loading>{text.connecting}</Loading>;
    return (
        <SessionContext.Provider value={session}>
            <LocaleContext.Provider value={appLocale(session.context.locale)}>
                <QueryClientProvider client={cache}>
                    <div className="dory-root" lang={session.context.locale} style={{ colorScheme: session.context.theme }}>
                        <ErrorBoundary>{children}</ErrorBoundary>
                    </div>
                </QueryClientProvider>
            </LocaleContext.Provider>
        </SessionContext.Provider>
    );
}

const windows = { '15m': 900_000, '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000 };
export type ViewQueryOptions = Omit<AppQuery, 'viewId' | 'from' | 'to'> & {
    viewId?: string;
    range?: keyof typeof windows | Pick<AppQuery, 'from' | 'to'>;
    enabled?: boolean;
};

/** Uses the first accessible view by default. Results never outlive the current SDK session. */
export function useViewQuery({ viewId, range = '15m', enabled = true, ...options }: ViewQueryOptions = {}) {
    const dory = useDory();
    const text = useUiMessages();
    const views = useQuery({
        queryKey: ['dory', 'views'],
        queryFn: ({ signal }) => dory.views.list({ signal }),
        enabled: enabled && !viewId,
    });
    const id = viewId ?? views.data?.[0]?.id;
    const page = useQuery({
        queryKey: ['dory', 'query', id, range, options],
        enabled: enabled && Boolean(id),
        queryFn: async ({ signal }) => {
            if (!id) throw new Error(text.select);
            const to = Date.now();
            const bounds = typeof range === 'string' ? { from: to - windows[range], to } : { from: range.from, to: range.to };
            const query = { ...options, viewId: id, ...bounds };
            return { ...(await dory.data.query(query, { signal })), query };
        },
    });
    return {
        view: views.data?.find(view => view.id === id),
        rows: page.data?.rows ?? [],
        hasMore: page.data?.hasMore ?? false,
        nextCursor: page.data?.nextCursor,
        query: page.data?.query,
        loading: enabled && (page.isFetching || (!viewId && views.isFetching)),
        error: (!viewId && views.error) || page.error,
        refresh: () => void (id ? page.refetch() : views.refetch()),
    };
}
