'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQueryStates, parseAsString } from 'nuqs';
import { useAtomValue, useStore } from 'jotai';
import { useQueries, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, X } from 'lucide-react';
import { z } from 'zod';
import { toast } from 'sonner';
import type { AppSession } from '@getdory/app-protocol';
import { createSnapshotBinding, defaultSql, isSnapshotTab, quote, titleFor, type QueryTab, type SnapshotBinding } from '@/lib/apps/snapshot-tabs';
import { SqlSourceSidebar } from '@/components/sql-workspace/sql-source-sidebar';
import { useDriverRequest } from '@/components/app-workspace/driver-query';
import { SqlSourceProvider, useSqlSource } from '@/components/app-workspace/sql-source';
import type { useSqlConsoleClient } from './hooks/useSqlConsoleClient';
import { sessionIdByTabAtom } from './sql-console.store';
import { requestToken } from '@/lib/apps/frame';
import { useSnapshotMemory } from '@/components/app-workspace/workspace-memory';
import { restoreSnapshotDraft, type SnapshotSource as Source } from '@/lib/apps/snapshot-draft';
import { viewTarget } from '@/lib/apps/workspace';
import { useFrameBridge } from '@/components/app-development/frame';
import { cn } from '@dory/web-utils';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AppFailure } from '@/components/app-workspace/session';
import { SnapshotSavedQueries, SnapshotSaveQuery } from './components/saved-queries/snapshot-saved-queries';

const positive = z.int().positive();
const sourceSchema = z.object({ table: z.string().min(1), version: positive });
const savedSchema = z.object({
    sql: z.string().max(32768),
    sources: z.array(sourceSchema).min(1).max(4),
    title: z.string().max(240).optional(),
    description: z.string().max(4000).optional(),
});
const metadata = z.object({
    version: positive,
    versions: z.array(z.object({ version: positive })),
    fields: z.array(z.object({ name: z.string(), kind: z.string(), type: z.string() })),
});

type Saved = z.infer<typeof savedSchema>;
type Props = { session: AppSession; organization: string; children: ReactNode };
const options = { networkMode: 'always', gcTime: 0, staleTime: Infinity, retry: false } as const;

const snapshotParams = { table: parseAsString, version: parseAsString };

export default function SnapshotProvider({ session, organization, children }: Props) {
    const { bridge, dev } = useFrameBridge();
    const labels = useTranslations('CatalogSchemaSidebar');
    const [params] = useQueryStates(snapshotParams);
    // Consume a handoff once per entry. Updating the active version must not
    // recreate the editor or treat the resulting URL as a second handoff.
    const [{ table, version: requested }] = useState(params);
    const { sessionId, manifest } = session;
    const view = manifest.workspace.views.find(v => 'builtin' in v && v.builtin === 'dory.sql-console')!;

    const dispatch = useDriverRequest(sessionId);
    const initial = useQuery({
        ...options,
        queryKey: ['snapshot-console', sessionId, table, requested],
        queryFn: async ({ signal }) => {
            if (!bridge) throw Error('SESSION_CLOSED');
            const [raw, current, library] = await Promise.all([
                dispatch({ method: 'listTables', params: {} }, signal),
                bridge.getState(sessionId, manifest.workspace.defaultView),
                bridge.getState(sessionId, view.id),
            ]);
            const tables = z.array(z.string()).parse(raw);
            if (!tables.length) return null;
            const selected = table ?? (typeof current.table === 'string' && tables.includes(current.table) ? current.table : tables[0]);
            if (!tables.includes(selected)) throw Error('INVALID_TABLE');
            const version = requested !== null ? positive.parse(Number(requested)) : current.table === selected ? positive.optional().parse(current.version) : undefined;
            const saved = z.array(savedSchema).max(50).safeParse(library.queries);
            return { tables, source: { table: selected, version }, saved: saved.success ? saved.data : [] };
        },
    });
    if (initial.error) return <AppFailure error={initial.error} retry={initial.refetch} />;
    if (initial.data === null) return <div className="m-auto text-sm text-muted-foreground">{labels('No tables')}</div>;
    if (!initial.data) return <DelayedLoader />;

    return (
        <SnapshotSession
            key={JSON.stringify([sessionId, table, requested])}
            {...initial.data}
            session={session}
            refreshing={initial.isFetching}
            refresh={() => void initial.refetch()}
            explicitSnapshot={table !== null && requested !== null}
            back={manifest.workspace.mode === 'full' ? viewTarget(organization, session, manifest.workspace.defaultView, initial.data.source.table, dev?.id).url : undefined}
            write={async queries => {
                if (!bridge) throw Error('SESSION_CLOSED');
                await bridge.setState(sessionId, view.id, { queries });
            }}
        >
            {children}
        </SnapshotSession>
    );
}

type Catalog = {
    session: AppSession;
    refresh: () => void;
    refreshing: boolean;
    source: Source;
    tables: string[];
    saved: Saved[];
    write: (queries: Saved[]) => Promise<void>;
    explicitSnapshot: boolean;
    back?: string;
};
const SnapshotCatalog = createContext<Catalog | null>(null);

function SnapshotSession({ children, ...catalog }: Catalog & { children: ReactNode }) {
    const { session, source, explicitSnapshot } = catalog;
    const memory = useSnapshotMemory(session);
    const store = useStore();
    const [binding] = useState(() => {
        const initial = restoreSnapshotDraft(
            memory.read(),
            session.sessionId,
            source,
            explicitSnapshot,
            (): QueryTab => ({
                tabId: requestToken(),
                userId: session.sessionId,
                connectionId: session.connection.id,
                tabType: 'sql',
                tabName: titleFor([source]),
                content: defaultSql(source.table),
                sources: [source],
            }),
        );
        return createSnapshotBinding(initial, session.connection.id, source, store);
    });
    return (
        <SnapshotCatalog.Provider value={catalog}>
            <SqlSourceProvider session={session} snapshot={binding}>
                {children}
            </SqlSourceProvider>
        </SnapshotCatalog.Provider>
    );
}

type SnapshotTab = {
    ready: boolean;
    columns: Map<string, string[]>;
    snapshot: { table: string; fields: z.infer<typeof metadata>['fields'] }[];
    limit?: number;
    setLimit: (value: number) => void;
    label: string;
    saveAction: (getSqlText: () => string, defaultTitle?: string) => ReactNode;
    tables: ReactNode;
    queries: ReactNode;
};
const SnapshotContext = createContext<SnapshotTab | null>(null);
export const useSnapshotTab = () => useContext(SnapshotContext);
export function SnapshotTables() {
    return useSnapshotTab()?.tables;
}
export function SnapshotQueries() {
    return useSnapshotTab()?.queries;
}

export function SnapshotControls({ binding, client, children }: { binding: SnapshotBinding; client: ReturnType<typeof useSqlConsoleClient>; children: ReactNode }) {
    const { session, source, tables, saved, write, back, refresh, refreshing } = useContext(SnapshotCatalog)!;
    const { sessionId, connection } = session;
    const { initial } = binding;
    const plugin = useSqlSource()!;
    const history = useAtomValue(plugin.history);
    const store = useStore();
    const { activeTab, activeTabId: id, editorRef: editor, addTab, runQuery, runningTabs } = client;
    const active = activeTab && isSnapshotTab(activeTab) ? activeTab : undefined;
    const sources = active?.sources ?? [source];
    const running = runningTabs[id] === 'running';
    const t = useTranslations('SnapshotConsole');
    const dispatch = useDriverRequest(sessionId);
    const memory = useSnapshotMemory(session);
    const queryClient = useQueryClient();
    const [limit, setLimit] = useState(initial.limit);
    const [filter, setFilter] = useState(initial.filter);
    const [library, update] = useState(saved);
    const libraryWrite = useMutation({
        mutationFn: write,
        onSuccess: (_, queries) => update(queries),
        onError: () => {
            toast.error(t('saveError'));
        },
    });
    const [expansion, setExpansion] = useState(() => initial.expansion ?? new Map<string, boolean>());
    const bound = new Set(sources.map(s => s.table));
    const expanded = new Set(tables.filter(name => expansion.get(name) ?? bound.has(name)));
    // Browsing a table must not add it to the execution scope. Only pinned
    // snapshots count towards the maximum of four joined tables.
    const visibleSources: Source[] = [
        ...sources,
        ...Array.from(expanded)
            .filter(name => !bound.has(name))
            .map(table => ({ table })),
    ];
    const describe = (src: Source) => ({
        ...options,
        queryKey: ['sql-metadata', sessionId, src],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
            const result = metadata.parse(await dispatch({ method: 'invoke', params: { method: 'describeSnapshot', args: { ...src } } }, signal));
            if (src.version && src.version !== result.version) throw Error('SNAPSHOT_UNAVAILABLE');
            return result;
        },
    });
    const metadataQueries = useQueries({ queries: visibleSources.map(describe) });
    const descriptions = metadataQueries.slice(0, sources.length);
    const ready = !!active && descriptions.every((q, i) => q.isSuccess && q.data.version === sources[i].version);
    const pinned = sources.map((src, i) => ({ ...src, version: src.version ?? descriptions[i].data?.version }));
    const byName = new Map(visibleSources.map((src, i) => [src.table, metadataQueries[i]]));
    const sourceFor = (table: string) => ({ table, version: byName.get(table)?.data?.version ?? pinned.find(src => src.table === table)?.version });
    const primary = pinned[0];
    const [, setParams] = useQueryStates(snapshotParams);

    useEffect(() => {
        if (id && primary.version) void setParams({ table: primary.table, version: String(primary.version) }, { history: 'replace' });
    }, [id, primary.table, primary.version, setParams]);
    useLayoutEffect(() => {
        if (active && active.sources.some((s, i) => !s.version && pinned[i].version)) binding.bind(id, pinned);
    }, [active, binding, id, pinned]);
    const latest = useRef({ filter, expansion, limit });
    useLayoutEffect(() => {
        latest.current = { filter, expansion, limit };
    });
    useLayoutEffect(
        () => () => {
            const values = editor.current?.getValuesByTabId() ?? {};
            const results = store.get(plugin.results);
            const sessions = store.get(sessionIdByTabAtom);
            const tabs = store
                .get(binding.tabsAtom)
                [connection.id].filter(isSnapshotTab)
                .map(tab => ({
                    ...tab,
                    content: values[tab.tabId] ?? tab.content,
                    output: results[sessions[tab.tabId]],
                }));
            memory.save({ ...latest.current, tabs, id: store.get(binding.activeAtom)[connection.id], history: store.get(plugin.history) });
        },
        [memory, store, editor, connection.id, binding, plugin.results, plugin.history],
    );
    const scalarFields = metadataQueries.map(
        q => q.data?.fields.filter(field => field.kind === 'scalar' && /^(U?Int|Float|Bool|(?:Large)?Utf8|Date|Timestamp<(?:SECOND|MILLISECOND))/i.test(field.type)) ?? [],
    );
    const snapshotColumns = new Map(pinned.map(({ table }, i) => [table, scalarFields[i].map(f => f.name)]));

    function change(next: Source[]) {
        if (!active) return void add(next);
        // Changing version or join scope invalidates the previous result immediately.
        store.set(sessionIdByTabAtom, old => ({ ...old, [id]: '' }));
        binding.bind(id, next);
    }
    function add(sources: Source[], content?: string, tabName?: string) {
        return addTab({ sources, content, tabName });
    }
    async function quickQuery(table: string) {
        const src = sourceFor(table);
        try {
            const version = src.version ?? (await queryClient.fetchQuery(describe(src))).version;
            const sql = defaultSql(table);
            const tabId = await add([{ table, version }], sql);
            await runQuery({ tabId, tabType: 'sql', userId: sessionId, connectionId: connection.id, content: sql }, { sqlOverride: sql, limit: 1000 });
        } catch {
            toast.error(t('unavailable'));
        }
    }
    const canJoin = !running && pinned.length < 4;
    function tableActions(name: string) {
        const i = pinned.findIndex(s => s.table === name);
        if (i < 0)
            return (
                <Button
                    variant="ghost"
                    size="icon-xs"
                    title={t('join')}
                    aria-label={t('join') + ' ' + name}
                    disabled={!canJoin}
                    onClick={() => change([...pinned, sourceFor(name)])}
                >
                    <Plus />
                </Button>
            );
        const desc = descriptions[i];
        return (
            <div className="flex shrink-0 items-center gap-0.5">
                {desc.data ? (
                    <Select
                        value={String(pinned[i].version)}
                        disabled={running}
                        onValueChange={v => v !== null && change(pinned.map((s, j) => (j === i ? { ...s, version: Number(v) } : s)))}
                    >
                        <SelectTrigger size="sm" className="h-6 gap-1 px-1.5 text-xs data-[size=sm]:h-6" aria-label={t('version') + ' ' + name}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {desc.data.versions.map(v => (
                                <SelectItem value={String(v.version)} key={v.version}>
                                    v{v.version}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                ) : desc.isError ? (
                    <Button size="sm" variant="outline" onClick={() => change(pinned.map((s, j) => (j === i ? { table: name } : s)))}>
                        {t('latest')}
                    </Button>
                ) : (
                    <DelayedLoader variant="inline" />
                )}
                {pinned.length > 1 && (
                    <Button size="icon-xs" variant="ghost" aria-label={t('remove') + ' ' + name} disabled={running} onClick={() => change(pinned.filter((_, j) => i !== j))}>
                        <X />
                    </Button>
                )}
            </div>
        );
    }

    const controls: SnapshotTab = {
        ready,
        columns: snapshotColumns,
        limit,
        setLimit,
        label: descriptions.some(d => d.isError) ? t('unavailable') : pinned.map(src => titleFor([src])).join(' + '),
        snapshot: pinned.map((src, i) => ({ table: src.table, fields: scalarFields[i] })),
        saveAction: (getSqlText, defaultTitle) => (
            <SnapshotSaveQuery
                session={session}
                disabled={!ready || libraryWrite.isPending}
                saved={library}
                getQuery={() => savedSchema.parse({ sql: getSqlText(), sources: pinned })}
                defaultTitle={defaultTitle}
                onLegacySave={entry =>
                    libraryWrite.mutateAsync([entry, ...library.filter(q => q.sql !== entry.sql || JSON.stringify(q.sources) !== JSON.stringify(entry.sources))].slice(0, 50))
                }
            />
        ),
        tables: (
            <div className="flex h-full min-h-0 flex-col">
                {back && (
                    <Link href={back} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'justify-start')}>
                        <ArrowLeft />
                        {connection.name}
                    </Link>
                )}
                <SqlSourceSidebar
                    filter={filter}
                    onFilterChange={setFilter}
                    refreshing={refreshing || metadataQueries.some(q => q.isRefetching)}
                    refreshDisabled={running}
                    onRefresh={() => {
                        refresh();
                        void queryClient.invalidateQueries({ queryKey: ['sql-metadata', sessionId] });
                    }}
                    tableList={{
                        tables: Array.from(new Set([...tables, ...bound]))
                            .filter(name => name.toLowerCase().includes(filter.toLowerCase()))
                            .map(name => ({ key: name, value: name, label: name, schemaName: null })),
                        activeDatabase: connection.name,
                        selectedTable: primary.table,
                        loading: false,
                        expandedTableKeys: expanded,
                        loadingTableKeys: new Set(visibleSources.filter((_, i) => metadataQueries[i].isPending).map(s => s.table)),
                        columnsByTableKey: Object.fromEntries(visibleSources.map((s, i) => [s.table, scalarFields[i].map(f => ({ columnName: f.name, columnType: f.type }))])),
                        onToggleTable: ({ key }) => setExpansion(old => new Map(old).set(key, !expanded.has(key))),
                        onOpenTableTab: ({ tableName }) => add([sourceFor(tableName)]),
                        onOpenQueryConsole: () => {
                            add(pinned);
                        },
                        onQueryTable: running ? undefined : ({ tableName }) => quickQuery(tableName),
                        onInsertColumn: ({ value }, column) => {
                            if (!bound.has(value)) {
                                if (!canJoin) return;
                                change([...pinned, sourceFor(value)]);
                            }
                            editor.current?.insertContentWithUndo(quote(value) + '.' + quote(column.columnName));
                        },
                        renderTableActions: ({ value }) => tableActions(value),
                    }}
                />
            </div>
        ),
        queries: (
            <SnapshotSavedQueries
                session={session}
                saved={library}
                history={history.flatMap(entry => (entry.status === 'success' && entry.sources ? [{ sql: entry.sql_text, sources: entry.sources }] : []))}
                saving={libraryWrite.isPending}
                onOpen={entry => add(entry.sources, entry.sql, entry.title)}
                onRemove={entry => libraryWrite.mutate(library.filter(item => item !== entry))}
            />
        ),
    };
    return <SnapshotContext.Provider value={controls}>{children}</SnapshotContext.Provider>;
}
