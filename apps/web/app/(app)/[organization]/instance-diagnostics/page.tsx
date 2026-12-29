'use client';

import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, CircleCheck, Info, RefreshCw, TriangleAlert } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import type { MySqlInstanceSnapshot, DiagnosticSection, MySqlDiagnosticLock } from '@dory/drivers/types';
import type { ConnectionListItem } from '@dory/shared/types/connections';
import { executeActionClient } from '@/lib/actions/client';
import { assessMySqlDiagnostics, LONG_QUERY_SECONDS, LONG_TRANSACTION_SECONDS, type DiagnosticTab } from '@/lib/mysql-diagnostics-assessment';
import { Alert, AlertDescription } from '@/registry/new-york-v4/ui/alert';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { useOrganizationId } from '../components/organization-context';

export default function InstanceDiagnosticsPage() {
    const organizationId = useOrganizationId();
    return <DiagnosticsWorkspace key={organizationId} organizationId={organizationId} />;
}

function DiagnosticsWorkspace({ organizationId }: { organizationId: string }) {
    const t = useTranslations('InstanceDiagnostics');
    const [connectionId, setConnectionId] = useState('');
    const sources = useQuery({
        queryKey: ['instance-diagnostics', 'connections', organizationId],
        queryFn: ({ signal }) => executeActionClient<{ connections: ConnectionListItem[] }>('connection.list', {}, { organizationId, signal }),
        retry: false,
    });
    const mysql = (sources.data?.connections ?? []).filter(({ connection }) => connection.type === 'mysql');
    const selected = mysql.some(({ connection }) => connection.id === connectionId) ? connectionId : '';

    return (
        <main className="mx-auto w-full max-w-6xl space-y-6 px-5 py-8 md:px-8">
            <header className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Activity className="size-4" /> MySQL 8.0 <Badge variant="outline">{t('ReadOnly')}</Badge>
                </div>
                <h1 className="text-2xl font-semibold tracking-tight">{t('Title')}</h1>
                <p className="text-sm text-muted-foreground">{t('Description')}</p>
            </header>
            {sources.isError ? (
                <Alert variant="destructive">
                    <AlertDescription>{t('ConnectionsFailed')}</AlertDescription>
                </Alert>
            ) : sources.isSuccess && mysql.length === 0 ? (
                <Alert>
                    <AlertDescription>{t('NoSources')}</AlertDescription>
                </Alert>
            ) : (
                <div className="max-w-sm space-y-2">
                    <Label htmlFor="diagnostic-source">{t('Source')}</Label>
                    <Select value={selected} onValueChange={value => value !== null && setConnectionId(value)} disabled={sources.isPending}>
                        <SelectTrigger id="diagnostic-source" className="w-full">
                            <SelectValue placeholder={t('SelectSource')} />
                        </SelectTrigger>
                        <SelectContent>
                            {mysql.map(({ connection }) => (
                                <SelectItem key={connection.id} value={connection.id}>
                                    {connection.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            {selected && !sources.isError && <Snapshot key={selected} connectionId={selected} organizationId={organizationId} />}
        </main>
    );
}

function Snapshot({ connectionId, organizationId }: { connectionId: string; organizationId: string }) {
    const t = useTranslations('InstanceDiagnostics');
    const format = useFormatter();
    const [tab, setTab] = useState<string>('sessions');
    const query = useQuery({
        queryKey: ['instance-diagnostics', 'snapshot', organizationId, connectionId],
        queryFn: ({ signal }) =>
            executeActionClient<MySqlInstanceSnapshot>('schema.getMySqlInstanceDiagnostics', { connectionId }, { organizationId, currentConnectionId: connectionId, signal }),
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    const data = query.data;
    const detail = query.error && 'details' in query.error ? query.error.details : undefined;
    const reason = detail && typeof detail === 'object' && 'reason' in detail ? detail.reason : undefined;
    const error = reason === 'UnsupportedServer' || reason === 'Timeout' || reason === 'IdentityUnavailable' || reason === 'Busy' ? reason : 'Failed';
    const elapsed = (seconds: number | null) => (seconds === null ? '—' : t('Seconds', { seconds }));
    const columns = (...names: Parameters<typeof t>[0][]) => names.map(name => t(name));
    const lockCells = (row: MySqlDiagnosticLock) => [row.waitingId, row.blockingId, row.database, row.table, row.waitingMode, row.blockingMode, elapsed(row.seconds)];
    const lockColumns = columns('WaitingSession', 'BlockingSession', 'Database', 'Table', 'WaitingMode', 'BlockingMode', 'WaitAge');

    return (
        <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4 md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                    <h2 className="font-semibold">{t('Snapshot')}</h2>
                    {data && (
                        <p className="text-sm text-muted-foreground">
                            {t('SampledAt', { time: format.dateTime(new Date(data.sampledAt), { dateStyle: 'medium', timeStyle: 'medium' }), version: data.version })}
                        </p>
                    )}
                </div>
                <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                    <RefreshCw className={query.isFetching ? 'size-4 animate-spin' : 'size-4'} />
                    {t('Refresh')}
                </Button>
            </div>
            {query.isPending && !query.isError && (
                <p role="status" className="text-sm text-muted-foreground">
                    {t('Loading')}
                </p>
            )}
            {query.isError && (
                <Alert variant="destructive">
                    <AlertDescription>
                        {t(error)}
                        {data && <span> {t('PreviousSnapshot')}</span>}
                    </AlertDescription>
                </Alert>
            )}
            {data && (
                <Tabs value={tab} onValueChange={setTab} className="min-w-0">
                    <DiagnosticConclusion snapshot={data} onOpen={setTab} />
                    <TabsList className="h-auto max-w-full flex-wrap justify-start">
                        <TabsTrigger value="sessions">{t('Sessions')}</TabsTrigger>
                        <TabsTrigger value="transactions">{t('Transactions')}</TabsTrigger>
                        <TabsTrigger value="rowLocks">{t('RowLocks')}</TabsTrigger>
                        <TabsTrigger value="metadataLocks">{t('MetadataLocks')}</TabsTrigger>
                    </TabsList>
                    <TabsContent value="sessions" className="min-w-0">
                        <DiagnosticTable
                            title={t('Sessions')}
                            section={data.sessions}
                            description={t('SessionsNote')}
                            columns={columns('SessionId', 'Database', 'Command', 'State', 'StateAge')}
                            cells={row => [row.id, row.database, row.command, row.state, elapsed(row.seconds)]}
                        />
                    </TabsContent>
                    <TabsContent value="transactions" className="min-w-0">
                        <DiagnosticTable
                            title={t('Transactions')}
                            section={data.transactions}
                            description={t('TransactionsNote')}
                            columns={columns('SessionId', 'State', 'TransactionAge', 'RowsLocked', 'RowsModified')}
                            cells={row => [row.sessionId, row.state, elapsed(row.seconds), row.rowsLocked, row.rowsModified]}
                        />
                    </TabsContent>
                    <TabsContent value="rowLocks" className="min-w-0">
                        <DiagnosticTable title={t('RowLocks')} section={data.rowLocks} description={t('RowLocksNote')} columns={lockColumns} cells={lockCells} />
                    </TabsContent>
                    <TabsContent value="metadataLocks" className="min-w-0">
                        <DiagnosticTable
                            title={t('MetadataLocks')}
                            section={data.metadataLocks}
                            description={t('MetadataLocksNote')}
                            columns={lockColumns.slice(0, -1)}
                            cells={row => lockCells(row).slice(0, -1)}
                        />
                    </TabsContent>
                </Tabs>
            )}
        </section>
    );
}

const sectionLabels = { sessions: 'Sessions', transactions: 'Transactions', rowLocks: 'RowLocks', metadataLocks: 'MetadataLocks' } as const;

function DiagnosticConclusion({ snapshot, onOpen }: { snapshot: MySqlInstanceSnapshot; onOpen: (tab: DiagnosticTab) => void }) {
    const t = useTranslations('InstanceDiagnostics');
    const summary = useTranslations('InstanceDiagnostics.Conclusion');
    const format = useFormatter();
    const { verdict, observed, limited, idleLongTransactions } = assessMySqlDiagnostics(snapshot);
    const Icon = verdict === 'Attention' ? TriangleAlert : verdict === 'Limited' ? Info : CircleCheck;
    const tone = verdict === 'Attention' ? 'text-amber-700 dark:text-amber-400' : verdict === 'Limited' ? 'text-muted-foreground' : 'text-emerald-700 dark:text-emerald-400';

    return (
        <section aria-label={summary('Title')} className="mb-2 space-y-2 rounded-md border bg-muted/30 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{summary('Title')}</h3>
                <Badge variant="outline" className={tone}>
                    <Icon className="size-3.5" aria-hidden="true" />
                    {summary(verdict)}
                </Badge>
            </div>
            {verdict === 'Clear' && <p className="text-muted-foreground">{summary('ClearDetail', { query: LONG_QUERY_SECONDS, transaction: LONG_TRANSACTION_SECONDS })}</p>}
            {observed.length > 0 && (
                <ul className="space-y-2">
                    {observed.map(({ kind, count, tab }) => (
                        <li key={kind} className="rounded-md border bg-background px-3 py-2">
                            <button type="button" className="text-left font-medium underline-offset-4 hover:underline" onClick={() => onOpen(tab)}>
                                {summary(kind, { count, seconds: tab === 'transactions' ? LONG_TRANSACTION_SECONDS : LONG_QUERY_SECONDS })}
                            </button>
                            <p className="text-muted-foreground">{summary(`${kind}Advice`)}</p>
                            {tab === 'transactions' && idleLongTransactions > 0 && (
                                <p className="text-muted-foreground">{summary('IdleTransactions', { count: idleLongTransactions })}</p>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {limited.length > 0 && <p className="text-muted-foreground">{summary('LimitedDetail', { modules: format.list(limited.map(key => t(sectionLabels[key]))) })}</p>}
            <p className="text-xs text-muted-foreground">{summary('Scope')}</p>
        </section>
    );
}

function DiagnosticTable<T>({
    title,
    section,
    description,
    columns,
    cells,
}: {
    title: string;
    section: DiagnosticSection<T>;
    description: string;
    columns: string[];
    cells: (row: T) => ReactNode[];
}) {
    const t = useTranslations('InstanceDiagnostics');
    return (
        <div className="space-y-3 pt-2">
            <p className="text-sm text-muted-foreground">{description}</p>
            {section.status !== 'available' ? (
                <Alert>
                    <AlertDescription>{t(section.status)}</AlertDescription>
                </Alert>
            ) : section.rows.length === 0 ? (
                <p className="rounded-md border p-4 text-sm text-muted-foreground">{t('Empty')}</p>
            ) : (
                <>
                    {section.truncated && <p className="text-sm text-muted-foreground">{t('Truncated', { count: section.rows.length })}</p>}
                    <div className="rounded-md border">
                        <Table aria-label={title}>
                            <TableHeader className="bg-muted/50">
                                <TableRow>
                                    {columns.map(column => (
                                        <TableHead scope="col" key={column}>
                                            {column}
                                        </TableHead>
                                    ))}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {section.rows.map((row, index) => (
                                    <TableRow key={index}>
                                        {cells(row).map((cell, column) => (
                                            <TableCell key={column} className="font-mono text-xs">
                                                {cell ?? '—'}
                                            </TableCell>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                </>
            )}
        </div>
    );
}
