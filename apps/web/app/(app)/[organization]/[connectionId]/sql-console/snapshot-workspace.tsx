'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useQueryStates, parseAsString } from 'nuqs';
import { useAtomValue } from 'jotai';
import { hasSelectLimit } from '@dory/shared/utils/enforce-select-limit';
import { sqlEditorSettingsAtom } from '@/shared/stores/sql-editor-settings.store';
import { useSqlLayout } from './hooks/useSqlLayout';
import { buildEditorResultLayoutScopeKey, useSqlEditorLayout } from './hooks/use-sql-editor-layout';
import { useOrganizationPermissions } from '../../components/organization-context';
import { useInlineSqlControls } from './components/copilot-modes/use-inline-sql-controls';
import { editorSelectionByTabAtom } from './sql-console.store';
import { useQueries, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, Plus, X } from 'lucide-react';
import { z } from 'zod';
import { saveTextDownload, type AppSession, type DriverCall } from '@getdory/app-protocol';
import type { SQLTab } from '@dory/shared/types/tabs';
import { SqlWorkspace } from '@/components/sql-workspace/sql-workspace';
import { SqlSourceSidebar } from '@/components/sql-workspace/sql-source-sidebar';
import { SqlQueryPane, SqlQueryToolbar, SqlRunOptions } from '@/components/sql-workspace/sql-query-pane';
import { LocalSqlResult } from '@/components/sql-workspace/local-sql-result';
import { requestToken } from '@/lib/apps/frame';
import { useSnapshotMemory } from '@/components/app-workspace/workspace-memory';
import { restoreSnapshotDraft, type SnapshotDraft, type SnapshotSource as Source } from '@/lib/apps/snapshot-draft';
import { viewTarget } from '@/lib/apps/workspace';
import { useFrameBridge } from '@/components/app-development/frame';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AppFailure } from '@/components/app-workspace/session';
import type { SQLEditorHandle } from './components/sql-editor';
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
const response = z.object({
    columns: z.array(z.string()).max(512),
    rows: z.array(z.array(z.unknown())).max(1000),
    sources: z.array(sourceSchema.extend({ count: z.int().nonnegative() })),
    more: z.boolean(),
    ms: z.number(),
});
type Saved = z.infer<typeof savedSchema>;
export type Draft = SnapshotDraft<QueryTab, Saved>;
type Result = z.infer<typeof response>;
type QueryTab = Extract<SQLTab, { tabType: 'sql' }> & { sources: Source[]; output?: Result; failure?: boolean };
type Props = { session: AppSession; organization: string; defaultLayout?: number[] };
type Dispatch = (request: DriverCall, signal: AbortSignal) => Promise<unknown>;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const options = { networkMode: 'always', gcTime: 0, staleTime: Infinity, retry: false } as const;

const snapshotParams = { table: parseAsString, version: parseAsString };

export default function SnapshotWorkspace({ session, organization, defaultLayout }: Props) {
    const { bridge, dev } = useFrameBridge();
    const labels = useTranslations('CatalogSchemaSidebar');
    const [params] = useQueryStates(snapshotParams);
    // Consume a handoff once per entry. Updating the active version must not
    // recreate the editor or treat the resulting URL as a second handoff.
    const [{ table, version: requested }] = useState(params);
    const { sessionId, manifest } = session;
    const view = manifest.workspace.views.find(v => 'builtin' in v && v.builtin === 'dory.sql-console')!;
    const dispatch: Dispatch = async (request, signal) => {
        signal.throwIfAborted();
        if (!bridge) throw Error('DRIVER_UNAVAILABLE');
        const id = requestToken();
        const cancel = () => void bridge.cancel(sessionId, id).catch(() => {});
        signal.addEventListener('abort', cancel, { once: true });
        try {
            return await bridge.call(sessionId, id, request);
        } finally {
            signal.removeEventListener('abort', cancel);
        }
    };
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
        <Console
            key={JSON.stringify([sessionId, table, requested])}
            {...initial.data}
            session={session}
            dispatch={dispatch}
            defaultLayout={defaultLayout}
            refreshing={initial.isFetching}
            refresh={() => void initial.refetch()}
            explicitSnapshot={table !== null && requested !== null}
            back={manifest.workspace.mode === 'full' ? viewTarget(organization, session, manifest.workspace.defaultView, initial.data.source.table, dev?.id).url : undefined}
            write={async queries => {
                if (!bridge) throw Error('SESSION_CLOSED');
                await bridge.setState(sessionId, view.id, { queries });
            }}
        />
    );
}

function Console({
    session,
    dispatch,
    defaultLayout,
    refresh,
    refreshing,
    source,
    tables,
    saved,
    write,
    explicitSnapshot,
    back,
}: {
    session: AppSession;
    dispatch: Dispatch;
    defaultLayout?: number[];
    refresh: () => void;
    refreshing: boolean;
    source: Source;
    tables: string[];
    saved: Saved[];
    write: (queries: Saved[]) => Promise<void>;
    explicitSnapshot: boolean;
    back?: string;
}) {
    const t = useTranslations('SnapshotConsole');
    const locale = useLocale();
    const native = useTranslations('SqlConsole.Toolbar');
    const settings = useAtomValue(sqlEditorSettingsAtom);
    // Reserve room for the snapshot controls until the user sizes the native sidebar.
    const { normalizedLayout, onLayout } = useSqlLayout(defaultLayout ?? [25, 75]);
    const queryClient = useQueryClient();
    const { sessionId, connection } = session;
    const editor = useRef<SQLEditorHandle>(null);
    const controller = useRef<AbortController | null>(null);
    useEffect(() => () => controller.current?.abort(), []);
    const makeTab = (sources: Source[], content = 'SELECT *\nFROM ' + quote(sources[0].table) + '\nLIMIT 100'): QueryTab => ({
        tabId: requestToken(),
        userId: sessionId,
        connectionId: connection.id,
        tabType: 'sql',
        tabName: sources[0].table,
        content,
        sources,
    });
    const memory = useSnapshotMemory(session);
    const [initial] = useState(() => restoreSnapshotDraft(memory.read(), sessionId, source, explicitSnapshot, () => makeTab([source])));
    const [tabs, setTabs] = useState(initial.tabs);
    const [id, activate] = useState(initial.id);
    const active = tabs.find(tab => tab.tabId === id)!;
    const editorLayout = useSqlEditorLayout(buildEditorResultLayoutScopeKey({ tabId: id, connectionId: connection.id }));
    const [limit, setLimit] = useState(initial.limit);
    const queryLimit = Math.min(limit ?? settings.queryLimit ?? 1000, 1000);
    const [filter, setFilter] = useState(initial.filter);
    const [library, update] = useState(saved);
    const [history, record] = useState(initial.history);
    const latest = useRef<Draft>(initial);
    useLayoutEffect(
        () => () => {
            // A fast navigation can happen before Monaco's debounced tab update.
            const values = editor.current?.getValuesByTabId() ?? {};
            const draft = latest.current;
            memory.save({ ...draft, tabs: draft.tabs.map(tab => ({ ...tab, content: values[tab.tabId] ?? tab.content })) });
        },
        [memory],
    );
    const [downloadError, report] = useState(false);
    const libraryWrite = useMutation({ mutationFn: write, onSuccess: (_, queries) => update(queries) });
    function patch(key: string, changes: Partial<QueryTab>) {
        setTabs(all => all.map(tab => (tab.tabId === key ? { ...tab, ...changes } : tab)));
    }
    function add(sources = active.sources, sql?: string, title?: string) {
        const tab = makeTab(sources, sql);
        if (title) {
            tab.tabName = title;
            tab.nameEdited = true;
        }
        setTabs(all => [...all, tab]);
        activate(tab.tabId);
        return tab;
    }
    function close(removed: string) {
        const left = tabs.filter(tab => tab.tabId !== removed);
        if (!left.length) left.push(makeTab([source]));
        setTabs(left);
        if (removed === id) activate(left[0].tabId);
    }
    const [expansion, setExpansion] = useState(() => initial.expansion ?? new Map<string, boolean>());
    const bound = new Set(active.sources.map(s => s.table));
    const expanded = new Set(tables.filter(name => expansion.get(name) ?? bound.has(name)));
    // Browsing a table must not add it to the execution scope. Only pinned
    // snapshots count towards the maximum of four joined tables.
    const visibleSources: Source[] = [
        ...active.sources,
        ...Array.from(expanded)
            .filter(name => !bound.has(name))
            .map(table => ({ table })),
    ];
    const describe = (src: Source) => ({
        ...options,
        queryKey: ['sql-metadata', sessionId, src],
        queryFn: async ({ signal }: { signal: AbortSignal }) =>
            metadata.parse(await dispatch({ method: 'invoke', params: { method: 'describeSnapshot', args: { ...src } } }, signal)),
    });
    const metadataQueries = useQueries({ queries: visibleSources.map(describe) });
    const descriptions = metadataQueries.slice(0, active.sources.length);
    const ready = descriptions.every(q => q.isSuccess);
    const pinned = active.sources.map((src, i) => ({ ...src, version: descriptions[i].data?.version ?? src.version }));
    const byName = new Map(visibleSources.map((src, i) => [src.table, metadataQueries[i]]));
    const sourceFor = (table: string) => ({ table, version: byName.get(table)?.data?.version ?? pinned.find(src => src.table === table)?.version });
    const primary = pinned[0];
    const [, setParams] = useQueryStates(snapshotParams);
    const tabLabels = tabs.map(tab => {
        if (tab.nameEdited) return tab;
        const sources = tab.tabId === id ? pinned : tab.sources;
        const { table, version } = sources[0];
        return { ...tab, tabName: table + (version ? ' · v' + version : '') + (sources.length > 1 ? ' +' + (sources.length - 1) : '') };
    });
    useEffect(() => {
        if (primary.version) void setParams({ table: primary.table, version: String(primary.version) }, { history: 'replace' });
    }, [primary.table, primary.version, setParams]);
    useLayoutEffect(() => {
        const resolved = active.sources.some((s, i) => s.version !== pinned[i].version) ? tabs.map(tab => (tab.tabId === id ? { ...tab, sources: pinned } : tab)) : tabs;
        latest.current = { tabs: resolved, id, filter, history, expansion, limit };
    });
    const scalarFields = metadataQueries.map(
        q => q.data?.fields.filter(field => field.kind === 'scalar' && /^(U?Int|Float|Bool|(?:Large)?Utf8|Date|Timestamp<(?:SECOND|MILLISECOND))/i.test(field.type)) ?? [],
    );
    const snapshotColumns = new Map(pinned.map(({ table }, i) => [table, scalarFields[i].map(f => f.name)]));
    const readSql = () => editor.current?.getValue(id) ?? active.content;
    const selected = () => savedSchema.parse({ sql: readSql(), sources: pinned });
    const selection = useAtomValue(editorSelectionByTabAtom)[id];
    const permissions = useOrganizationPermissions();
    const { dev } = useFrameBridge();
    const inline = useInlineSqlControls({
        enabled: ready && !dev && Boolean(permissions?.work.write),
        activeTab: active,
        editorRef: editor,
        workspaceActive: true,
        selection,
        connectionId: connection.id,
        connectionType: 'duckdb',
        getSqlText: readSql,
        onInsert: (key, content) => patch(key, { content }),
        snapshot: pinned.map((src, i) => ({ table: src.table, fields: scalarFields[i] })),
    });
    const hasSelection = selection && selection.end > selection.start;
    const sqlToRun = () => (hasSelection ? readSql().slice(selection.start, selection.end) : readSql());
    const runLabel = native(hasSelection ? 'RunSelected' : 'Run') + ' ( Limit: ' + (hasSelectLimit(sqlToRun(), 'default') ? 'SQL' : queryLimit) + ' )';
    const run = useMutation({
        mutationFn: async ({ query, signal, limit }: { query: Saved; signal: AbortSignal; key: string; limit: number }) => {
            const value = await dispatch({ method: 'invoke', params: { method: 'querySnapshotSql', args: { sql: query.sql, tables: query.sources, limit } } }, signal);
            signal.throwIfAborted();
            return response.parse(value);
        },
        onSuccess: (output, { key, query }) => {
            patch(key, { output, sources: query.sources });
            record(previous => [query, ...previous].slice(0, 20));
        },
        onError: (_, { key, signal }) => {
            if (!signal.aborted) patch(key, { failure: true });
        },
        onSettled: () => {
            controller.current = null;
        },
    });
    function submit(key: string, query: Saved) {
        if (controller.current || !query.sql.trim()) return;
        controller.current = new AbortController();
        patch(key, { output: undefined, failure: false });
        report(false);
        run.mutate({ key, query, limit: hasSelectLimit(query.sql, 'default') ? 1000 : queryLimit, signal: controller.current.signal });
    }
    async function quickQuery(table: string) {
        const src = sourceFor(table);
        const tab = add([src]);
        try {
            const version = src.version ?? (await queryClient.fetchQuery(describe(src))).version;
            submit(tab.tabId, { sql: tab.content, sources: [{ table, version }] });
        } catch {
            patch(tab.tabId, { failure: true });
        }
    }
    function execute() {
        if (!ready) return;
        try {
            submit(id, savedSchema.parse({ sql: sqlToRun(), sources: pinned }));
        } catch {
            patch(id, { failure: true });
        }
    }
    function change(sources: Source[]) {
        patch(id, { sources, output: undefined, failure: false });
    }
    const results = active.output;
    const failed = descriptions.some(d => d.isError);
    const resultKey = sessionId + ':' + id;
    const toolbar = (
        <SqlQueryToolbar
            runLabel={runLabel}
            cancelLabel={native('Stop')}
            disabled={!ready}
            running={run.isPending}
            onRun={execute}
            onCancel={() => controller.current?.abort()}
            {...inline.toolbar}
            runOptions={
                <SqlRunOptions
                    disabled={run.isPending || !ready}
                    onRun={execute}
                    runLabel={runLabel}
                    queryLimit={queryLimit}
                    maxRows={1000}
                    onLimitChange={v => setLimit(Number(v))}
                />
            }
            actions={
                <>
                    <span className="truncate text-xs text-muted-foreground" title={t('limits')}>
                        {t('limits')}
                    </span>
                    <SnapshotSaveQuery
                        session={session}
                        disabled={!ready || libraryWrite.isPending}
                        saved={library}
                        getQuery={selected}
                        defaultTitle={active.nameEdited ? active.tabName : undefined}
                        onLegacySave={entry =>
                            libraryWrite.mutateAsync(
                                [entry, ...library.filter(q => q.sql !== entry.sql || JSON.stringify(q.sources) !== JSON.stringify(entry.sources))].slice(0, 50),
                            )
                        }
                    />
                </>
            }
        />
    );
    const canJoin = !run.isPending && pinned.length < 4;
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
                        disabled={run.isPending}
                        onValueChange={v => change(pinned.map((s, j) => (j === i ? { ...s, version: Number(v) } : s)))}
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
                    <Button size="icon-xs" variant="ghost" aria-label={t('remove') + ' ' + name} disabled={run.isPending} onClick={() => change(pinned.filter((_, j) => i !== j))}>
                        <X />
                    </Button>
                )}
            </div>
        );
    }
    return (
        <SqlWorkspace
            mode="snapshot"
            defaultLayout={{ 'left-panel': normalizedLayout[0], 'middle-panel': normalizedLayout[1] }}
            onLayoutChanged={layout => onLayout([layout['left-panel'], layout['middle-panel']])}
            sidebar={{
                tables: (
                    <div className="flex h-full min-h-0 flex-col">
                        {back && (
                            <Button asChild variant="ghost" size="sm" className="justify-start">
                                <Link href={back}>
                                    <ArrowLeft />
                                    {connection.name}
                                </Link>
                            </Button>
                        )}
                        <SqlSourceSidebar
                            filter={filter}
                            onFilterChange={setFilter}
                            refreshing={refreshing || metadataQueries.some(q => q.isRefetching)}
                            refreshDisabled={run.isPending}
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
                                columnsByTableKey: Object.fromEntries(
                                    visibleSources.map((s, i) => [s.table, scalarFields[i].map(f => ({ columnName: f.name, columnType: f.type }))]),
                                ),
                                onToggleTable: ({ key }) => setExpansion(old => new Map(old).set(key, !expanded.has(key))),
                                onOpenTableTab: ({ tableName }) => add([sourceFor(tableName)]),
                                onOpenQueryConsole: () => {
                                    add(pinned);
                                },
                                onQueryTable: run.isPending ? undefined : ({ tableName }) => quickQuery(tableName),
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
                        history={history}
                        saving={libraryWrite.isPending}
                        onOpen={entry => add(entry.sources, entry.sql, entry.title)}
                        onRemove={entry => libraryWrite.mutate(library.filter(item => item !== entry))}
                    />
                ),
            }}
            tabs={{
                tabs: tabLabels,
                activeTabId: id,
                setActiveTabId: activate,
                addTab: () => void add(pinned),
                closeTab: close,
                closeOtherTabs: key => {
                    setTabs(tabs.filter(tab => tab.tabId === key));
                    activate(key);
                },
                updateTab: (key, changes) => {
                    if (changes.tabName !== undefined) patch(key, { tabName: changes.tabName, nameEdited: true });
                },
                reorderTabs: (from, to) =>
                    setTabs(prev => {
                        const next = [...prev],
                            i = next.findIndex(tab => tab.tabId === from),
                            j = next.findIndex(tab => tab.tabId === to);
                        if (i >= 0 && j >= 0) next.splice(j, 0, ...next.splice(i, 1));
                        return next;
                    }),
            }}
        >
            <SqlQueryPane
                toolbar={toolbar}
                layout={editorLayout}
                editor={{
                    editorHandle: editor,
                    ...inline.editor,
                    tabs,
                    activeTab: active,
                    workspaceActive: true,
                    sourceContext: { dialect: 'duckdb', snapshotColumns },
                    updateTab: (key, changes) => {
                        if ('content' in changes && changes.content !== undefined) patch(key, { content: changes.content });
                    },
                    onRunQuery: execute,
                    onNewTab: () => void add(pinned),
                }}
                results={
                    <>
                        {libraryWrite.isError && (
                            <div role="alert" className="px-3 text-sm text-destructive">
                                {t('saveError')}
                            </div>
                        )}
                        {downloadError && (
                            <div role="alert" className="px-3 text-sm text-destructive">
                                {t('downloadError')}
                            </div>
                        )}
                        {failed || active.failure ? (
                            <div role="alert" className="p-4 text-sm text-destructive">
                                {t(failed ? 'unavailable' : 'error')}
                            </div>
                        ) : run.isPending && run.variables.key === id ? (
                            <DelayedLoader />
                        ) : results ? (
                            <>
                                <div className="flex items-center gap-3 border-b px-3 py-1 text-xs text-muted-foreground">
                                    <span>
                                        {results.rows.length}
                                        {results.more ? '+' : ''} {t('rows')} · {Math.round(results.ms)} ms
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">{results.sources.map(s => s.table + ' · v' + s.version).join(' / ')}</span>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => {
                                            try {
                                                saveTextDownload({ filename: 'query-results.json', content: JSON.stringify(results) }, locale);
                                            } catch (error) {
                                                report(!(error instanceof Error && error.message === 'CANCELLED'));
                                            }
                                        }}
                                    >
                                        <Download />
                                        JSON
                                    </Button>
                                </div>
                                <Grid key={resultKey} result={results} storageKey={resultKey} />
                            </>
                        ) : (
                            <span className="m-auto text-sm text-muted-foreground">{t('empty')}</span>
                        )}
                    </>
                }
            />
        </SqlWorkspace>
    );
}

function Grid({ result, storageKey }: { result: Result; storageKey: string }) {
    const { rows, columns } = useMemo(() => {
        const used = new Set<string>();
        const columns = result.columns.map((label, i) => {
            const base = label || 'column_' + (i + 1);
            let name = base;
            for (let n = 2; used.has(name); n++) name = base + ' (' + n + ')';
            used.add(name);
            return { name };
        });
        return { columns, rows: result.rows.map(values => ({ rowData: Object.fromEntries(columns.map(({ name }, i) => [name, values[i]])) })) };
    }, [result]);
    return <LocalSqlResult rows={rows} columns={columns} storageKey={storageKey} />;
}
