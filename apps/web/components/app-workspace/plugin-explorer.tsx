'use client';

import { useEffect, useMemo, useState } from 'react';
import { useAtom } from 'jotai';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { ArrowLeft, RefreshCw, Table } from 'lucide-react';
import { Group, Panel, Separator } from 'react-resizable-panels';

import { DEFAULT_ROWS, MAX_ROWS, type AppSession, type Column, type DriverCall, type ScanPage } from '@getdory/app-protocol';
import { DataPreviewPaginationBar } from '@/app/(app)/[organization]/components/table-browser/components/data-preview/DataPreviewPaginationBar';
import { ColumnsSection } from '@/app/(app)/[organization]/components/table-browser/components/structure/columns-section';
import { StickyDataTable } from '@/components/@dory/ui/sticky-data-table';
import { ObjectGroup } from '@/components/explorer/components/sidebar/object-group';
import type { SidebarObjectTarget } from '@/components/explorer/components/sidebar/types';
import { ExplorerHeader } from '@/components/explorer/explorer-header';
import { ExplorerTabsShell } from '@/components/explorer/resources/shared/components/explorer-tabs-shell';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { requestToken } from '@/lib/apps/frame';
import { useFrameBridge } from '@/components/app-development/frame';
import { viewTarget } from '@/lib/apps/workspace';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { useWorkspaceMemory } from './workspace-memory';
import { AppFailure, PluginSessionBoundary } from './session';

const pageSizes = [DEFAULT_ROWS, 100, MAX_ROWS];
const emptyRows: ScanPage['rows'] = [];
const readOptions = { networkMode: 'always', staleTime: Infinity, gcTime: 0, retry: false } as const;
type ReadResults = { listTables: string[]; describeTable: Column[]; scan: ScanPage };

function useExplorerRead<M extends keyof ReadResults>(sessionId: string, call: DriverCall & { method: M }) {
    const { bridge } = useFrameBridge();
    return useQuery({
        ...readOptions,
        queryKey: ['plugin-explorer', sessionId, call],
        queryFn: async ({ signal }): Promise<ReadResults[M]> => {
            signal.throwIfAborted();
            if (!bridge) throw new Error('DRIVER_UNAVAILABLE');
            const id = requestToken();
            const cancel = () => void bridge.cancel(sessionId, id).catch(() => {});
            signal.addEventListener('abort', cancel);
            try {
                // The driver host validates each result against the request before IPC.
                return (await bridge.call(sessionId, id, call)) as ReadResults[M];
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        },
    });
}

export function PluginExplorer({ organization, connectionId }: { organization: string; connectionId: string }) {
    return (
        <PluginSessionBoundary connectionId={connectionId} viewId="dory.explorer">
            {(session: AppSession) => <Explorer key={session.sessionId} session={session} organization={organization} />}
        </PluginSessionBoundary>
    );
}

export function Explorer({ session, organization }: { session: AppSession; organization: string }) {
    const { bridge, dev } = useFrameBridge();
    const { connection, manifest, sessionId } = session;
    const queryClient = useQueryClient();
    const t = useTranslations('AppExplorer');
    const sidebar = useTranslations('CatalogSchemaSidebar');
    const center = useTranslations('AppCenter');
    const memory = useWorkspaceMemory();
    const [expanded, setExpanded] = useAtom(memory.expanded);
    const [filter, setFilter] = useAtom(memory.filter);
    const [urlTable, setTable] = useQueryState('table', parseAsString.withOptions({ history: 'push' }));
    const catalog = useExplorerRead(sessionId, { method: 'listTables', params: {} });
    const saved = useQuery({
        ...readOptions,
        queryKey: ['plugin-explorer', sessionId, 'default-view'],
        queryFn: () => bridge!.getState(sessionId, manifest.workspace.defaultView),
        enabled: !urlTable,
    });
    const tables = catalog.data ?? [];
    const previous = saved.data?.table;
    const selected = urlTable || (typeof previous === 'string' && tables.includes(previous) ? previous : tables[0]);
    const normalized = filter.trim().toLowerCase();
    const open = ({ name }: SidebarObjectTarget) => void setTable(name);
    useEffect(() => {
        if (!urlTable && selected && saved.isSuccess) void setTable(selected, { history: 'replace' });
    }, [selected, saved.isSuccess, urlTable, setTable]);
    const back = manifest.workspace.mode === 'full' ? viewTarget(organization, session, manifest.workspace.defaultView, selected, dev?.id).url : undefined;
    const error = catalog.error ?? (!urlTable ? saved.error : null);
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ['plugin-explorer', sessionId] });
    const breadcrumbs = [{ label: connection.name, href: back ?? viewTarget(organization, session, 'dory.explorer', undefined, dev?.id).url }];
    if (selected && tables.includes(selected)) breadcrumbs.push({ label: selected, href: viewTarget(organization, session, 'dory.explorer', selected, dev?.id).url });

    return (
        <main className="relative h-full w-full" data-testid="plugin-explorer">
            <Group orientation="horizontal" id="plugin-explorer-horizontal" defaultLayout={{ sidebar: 22, content: 78 }}>
                <Panel id="sidebar" minSize="15%" maxSize="40%">
                    <div className="flex h-full min-h-0 flex-col gap-2 bg-background p-2">
                        {back && (
                            <Button asChild variant="ghost" size="sm" className="min-w-0 justify-start">
                                <Link href={back}>
                                    <ArrowLeft />
                                    <span className="truncate">{t('backTo', { name: manifest.name })}</span>
                                </Link>
                            </Button>
                        )}
                        <div className="flex items-center gap-1">
                            <Input
                                value={filter}
                                onChange={event => setFilter(event.target.value)}
                                placeholder={sidebar('Filter tables or views')}
                                aria-label={sidebar('Filter tables or views')}
                            />
                            <Button variant="ghost" size="icon-sm" aria-label={center('refresh')} onClick={refresh} disabled={catalog.isFetching}>
                                <RefreshCw />
                            </Button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-auto">
                            <ObjectGroup
                                scopeKey={sessionId}
                                dbName={connection.name}
                                group={{ key: 'tables', label: sidebar('Tables'), icon: Table, emptyLabel: sidebar('No tables') }}
                                objectKind="table"
                                listTarget={{ database: connection.name, listKind: 'tables' }}
                                isExpanded={expanded}
                                isLoading={catalog.isLoading}
                                entries={tables.filter(name => name.toLowerCase().includes(normalized)).map(value => ({ value }))}
                                normalized={normalized}
                                selectedDatabase={connection.name}
                                selectedObject={selected ? { name: selected, objectKind: 'table' } : undefined}
                                onToggle={() => setExpanded(value => !value)}
                                onSelectList={() => setExpanded(true)}
                                onSelectObject={open}
                                onOpenObject={open}
                            />
                        </div>
                    </div>
                </Panel>
                <Separator className="w-1.5 bg-border transition-colors" />
                <Panel id="content" minSize="40%">
                    <div className="flex h-full min-h-0 flex-col">
                        <ExplorerHeader breadcrumbs={breadcrumbs} badgeLabel={t('readOnly')} />
                        <div className="min-h-0 flex-1">
                            {error ? (
                                <AppFailure error={error} retry={refresh} />
                            ) : catalog.isLoading || saved.isLoading ? (
                                <DelayedLoader className="h-full" />
                            ) : selected && tables.includes(selected) ? (
                                <TableView key={selected} sessionId={sessionId} table={selected} />
                            ) : (
                                <div className="grid h-full place-items-center text-sm text-muted-foreground">{tables.length ? t('missingTable') : sidebar('No tables')}</div>
                            )}
                        </div>
                    </div>
                </Panel>
            </Group>
        </main>
    );
}

function TableView({ sessionId, table }: { sessionId: string; table: string }) {
    const t = useTranslations('TableBrowser');
    const [savedTab, rememberTab] = useAtom(useWorkspaceMemory().tab);
    const [initialTab] = useState(savedTab);
    const [urlTab] = useQueryState('tab', parseAsString);
    useEffect(() => {
        rememberTab(urlTab === 'data' || urlTab === 'structure' ? urlTab : initialTab);
    }, [urlTab, initialTab, rememberTab]);
    const schema = useExplorerRead(sessionId, { method: 'describeTable', params: { table } });
    if (schema.error) return <AppFailure error={schema.error} retry={() => void schema.refetch()} />;
    if (!schema.data) return <DelayedLoader className="h-full" />;
    return (
        <ExplorerTabsShell
            initialTab={initialTab}
            resetKey={table}
            tabs={[
                { value: 'data', label: t('Data'), content: <TableRows sessionId={sessionId} table={table} columns={schema.data} /> },
                { value: 'structure', label: t('Structure'), lazy: true, content: <ColumnsSection tableName={table} columns={schema.data} /> },
            ]}
        />
    );
}

function Cell({ value }: { value: unknown }) {
    if (value == null) return <span className="text-muted-foreground">NULL</span>;
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const preview = text.length > 2048 ? text.slice(0, 2048) + '…' : text;
    return (
        <span title={preview} className="block max-w-80 truncate">
            {preview}
        </span>
    );
}

function TableRows({ sessionId, table, columns }: { sessionId: string; table: string; columns: Column[] }) {
    const t = useTranslations('TableBrowser');
    const [position, setPosition] = useAtom(useWorkspaceMemory().page);
    // Byte limits can end a page early. Only restore cursors for the same table.
    const { limit, offsets } = position?.table === table ? position : { limit: DEFAULT_ROWS, offsets: [0] };
    const setOffsets = (next: number[]) => setPosition({ table, limit, offsets: next });
    const offset = offsets[offsets.length - 1];
    const page = useExplorerRead(sessionId, { method: 'scan', params: { table, limit, offset } });
    const defs = useMemo<ColumnDef<Record<string, unknown>>[]>(
        () =>
            columns.map(({ name, type }, index) => ({
                id: String(index),
                header: () => (
                    <div className="max-w-80 truncate" title={name}>
                        {name} <span className="font-normal text-muted-foreground">{type}</span>
                    </div>
                ),
                accessorFn: row => (Object.hasOwn(row, name) ? row[name] : undefined),
                cell: ({ getValue }) => <Cell value={getValue()} />,
                meta: { className: 'text-left whitespace-nowrap' },
            })),
        [columns],
    );
    const rows = page.data?.rows ?? emptyRows;
    const dataTable = useReactTable({ data: rows, columns: defs, getCoreRowModel: getCoreRowModel() });
    const { hasMore, nextOffset, total } = page.data ?? {};
    const canAdvance = hasMore === true && nextOffset !== undefined && nextOffset > offset;

    return (
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border bg-card">
            {page.error ? (
                <AppFailure error={page.error} retry={() => void page.refetch()} />
            ) : (
                <StickyDataTable
                    key={offset}
                    table={dataTable}
                    loading={page.isLoading}
                    emptyText={t('No data')}
                    containerClassName="flex-1"
                    minBodyHeight="0"
                    tableClassName="table-auto"
                />
            )}
            <DataPreviewPaginationBar
                pageIndex={offsets.length - 1}
                pageSize={limit}
                pageSizeOptions={pageSizes}
                totalRowEstimate={null}
                currentPageRowCount={rows.length}
                hasNextPage={canAdvance}
                loading={page.isFetching}
                rowsLabel={total != null && rows.length ? t('Pagination.ShowingRangeExact', { start: offset + 1, end: offset + rows.length, total }) : null}
                onPageChange={index => {
                    if (index < offsets.length) setOffsets(offsets.slice(0, index + 1));
                    else if (canAdvance) setOffsets([...offsets, nextOffset]);
                }}
                onPageSizeChange={limit => setPosition({ table, limit, offsets: [0] })}
            />
        </div>
    );
}
