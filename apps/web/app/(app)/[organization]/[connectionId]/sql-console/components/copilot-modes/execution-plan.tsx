'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleCheck, GitFork, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { MYSQL_EXPLAIN_COLUMNS, type MySqlExplainTableResult, type QueryPlanNode, type QueryPlanResult } from '@dory/drivers/types';
import { executeActionClient } from '@/lib/actions/client';
import { assessExecutionPlan } from '@/lib/execution-plan-assessment';
import { Alert, AlertDescription } from '@/registry/new-york-v4/ui/alert';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';

type Input = { connectionId: string; organizationId: string; database?: string; identityId?: string; sql: string; cursor?: number };
type PlanState =
    | { scope: string; status: 'running' | 'canceled' }
    | { scope: string; status: 'done'; result: QueryPlanResult; input: Input }
    | { scope: string; status: 'failed'; reason: string };

const reasons = ['InvalidSql', 'SelectOne', 'UnsafeSql', 'UnsupportedServer', 'UnsupportedTable', 'UnsupportedMode', 'InvalidPlan', 'Timeout', 'Busy', 'IdentityUnavailable'];

function planErrorReason(error: unknown) {
    const details = error && typeof error === 'object' && 'details' in error ? error.details : null;
    const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : null;
    return typeof reason === 'string' && reasons.includes(reason) ? reason : 'Failed';
}

export function useExecutionPlan(scope: string) {
    const active = useRef<AbortController | null>(null);
    const [state, setState] = useState<PlanState | null>(null);
    const { mutateAsync, reset } = useMutation({
        gcTime: 0,
        retry: false,
        networkMode: 'always',
        mutationFn: ({ organizationId, signal, ...input }: Input & { signal: AbortSignal }) =>
            executeActionClient<QueryPlanResult>('query.explain', input, { organizationId, currentConnectionId: input.connectionId, signal }),
    });
    useEffect(
        () => () => {
            active.current?.abort();
            active.current = null;
            reset();
        },
        [scope, reset],
    );

    const close = () => {
        active.current?.abort();
        active.current = null;
        setState(null);
        reset();
    };
    const cancel = () => {
        close();
        setState({ scope, status: 'canceled' });
    };
    const start = async (input: Input) => {
        if (active.current) return;
        if (!input.sql.trim()) {
            setState({ scope, status: 'failed', reason: 'SelectOne' });
            return;
        }
        const controller = new AbortController();
        active.current = controller;
        setState({ scope, status: 'running' });
        try {
            const result = await mutateAsync({ ...input, signal: controller.signal });
            if (active.current === controller) setState({ scope, status: 'done', result, input });
        } catch (error) {
            if (active.current === controller) setState({ scope, status: 'failed', reason: planErrorReason(error) });
        } finally {
            if (active.current === controller) {
                active.current = null;
                reset();
            }
        }
    };
    return { state: state?.scope === scope ? state : null, start, cancel, close };
}

export function ExecutionPlanPanel({ state, onCancel, onClose }: { state: PlanState; onCancel: () => void; onClose: () => void }) {
    const t = useTranslations('ExecutionPlan');
    return (
        <section className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background" aria-label={t('Title')}>
            <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                <GitFork className="size-4 text-muted-foreground" />
                <h2 className="text-sm font-semibold">{t('Title')}</h2>
                <Badge variant="outline">MySQL · EXPLAIN</Badge>
                <span className="text-xs text-muted-foreground">{t('Estimates')}</span>
                <div className="ml-auto flex items-center gap-1">
                    {state.status === 'running' && (
                        <Button variant="outline" size="sm" onClick={onCancel}>
                            {t('Cancel')}
                        </Button>
                    )}
                    <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('Close')}>
                        <X className="size-4" />
                    </Button>
                </div>
            </header>
            {state.status === 'running' && (
                <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin" />
                    {t('Loading')}
                </p>
            )}
            {state.status === 'canceled' && (
                <p role="status" className="p-4 text-sm text-muted-foreground">
                    {t('Canceled')}
                </p>
            )}
            {state.status === 'failed' && (
                <div className="p-3">
                    <Alert variant="destructive">
                        <AlertDescription>{t(`Errors.${state.reason}`)}</AlertDescription>
                    </Alert>
                </div>
            )}
            {state.status === 'done' && <PlanDetails result={state.result} input={state.input} />}
        </section>
    );
}

function PlanAssessment({ result, onSelect }: { result: QueryPlanResult; onSelect: (id: string) => void }) {
    const t = useTranslations('ExecutionPlan.Assessment');
    const format = useFormatter();
    const { verdict, pointLookup, findings } = useMemo(() => assessExecutionPlan(result), [result]);
    const Icon = verdict === 'Good' ? CircleCheck : verdict === 'Review' ? TriangleAlert : Info;
    const tone = verdict === 'Good' ? 'text-emerald-700 dark:text-emerald-400' : verdict === 'Review' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground';
    return (
        <section aria-label={t('Title')} className="mb-3 rounded-md border bg-muted/30 px-3 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{t('Title')}</h3>
                <Badge variant="outline" className={tone}>
                    <Icon className="size-3.5" aria-hidden="true" />
                    {t(verdict)}
                </Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
                {pointLookup ? t('PointLookup', { table: pointLookup.table ?? pointLookup.operation, index: pointLookup.index ?? '' }) : t(`${verdict}Summary`)}
            </p>
            {findings.length > 0 && (
                <details className="mt-2 border-t pt-2" open={verdict === 'Review'}>
                    <summary className="w-fit cursor-pointer font-medium">{t('Advice')}</summary>
                    <ul className="mt-2 space-y-2">
                        {findings.slice(0, 3).map(({ kind, node, rows }) => (
                            <li key={`${node.id}:${kind}`} className="rounded-md border bg-background px-3 py-2">
                                <button type="button" onClick={() => onSelect(node.id)} className="max-w-full break-all text-left font-medium underline-offset-4 hover:underline">
                                    {t(`Findings.${kind}`)}
                                    {node.table ? ` · ${node.table}` : ''}
                                </button>
                                {rows !== undefined && <span className="ml-2 text-xs text-muted-foreground">{t('EstimatedRows', { count: format.number(rows) })}</span>}
                                <p className="mt-1 text-sm text-muted-foreground">{t(`Suggestions.${kind}`)}</p>
                            </li>
                        ))}
                    </ul>
                    {findings.length > 3 && <p className="mt-2 text-xs text-muted-foreground">{t('More', { count: findings.length - 3 })}</p>}
                </details>
            )}
        </section>
    );
}

function PlanDetails({ result, input }: { result: QueryPlanResult; input: Input }) {
    const t = useTranslations('ExecutionPlan');
    const format = useFormatter();
    const planId = useId();
    const [view, setView] = useState(result.nodes.length ? 'tree' : 'json');
    const [selected, setSelected] = useState(result.nodes[0]?.id);
    const table = useQuery({
        queryKey: ['execution-plan-table', planId],
        queryFn: ({ signal }) => {
            const { organizationId, ...request } = input;
            return executeActionClient<MySqlExplainTableResult>(
                'query.explain',
                { ...request, format: 'traditional' },
                { organizationId, currentConnectionId: request.connectionId, signal },
            );
        },
        enabled: view === 'table',
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
        refetchOnMount: false,
        networkMode: 'always',
    });
    const current = result.nodes.find(node => node.id === selected) ?? result.nodes[0];
    const tree = useMemo(() => {
        const children = new Map<string | null, QueryPlanNode[]>();
        for (const node of result.nodes) {
            const siblings = children.get(node.parentId) ?? [];
            siblings.push(node);
            children.set(node.parentId, siblings);
        }
        return children;
    }, [result]);
    const renderChildren = (parent: string | null) => {
        const children = tree.get(parent);
        if (!children?.length) return null;
        return (
            <ul className={parent === null ? 'space-y-1' : 'ml-3 space-y-1 border-l pl-2'}>
                {children.map(node => (
                    <li key={node.id}>
                        <Button
                            size="sm"
                            variant={current?.id === node.id ? 'secondary' : 'ghost'}
                            className="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left"
                            id={`${planId}-node-${node.id}`}
                            onClick={() => setSelected(node.id)}
                            aria-pressed={current?.id === node.id}
                        >
                            <span className="min-w-0 flex-1 truncate">
                                {node.kind === 'other' ? node.operation : t(`Kinds.${node.kind}`)}
                                {node.table ? ` · ${node.table}` : ''}
                            </span>
                            {node.access === 'ALL' && <Badge variant="outline">{t('FullScan')}</Badge>}
                        </Button>
                        {renderChildren(node.id)}
                    </li>
                ))}
            </ul>
        );
    };
    const metrics = current
        ? [
              [t('Operation'), current.operation],
              [t('Table'), current.table],
              [t('Access'), current.access],
              [t('Index'), current.index],
              [t('PossibleIndexes'), current.possibleIndexes?.join(', ')],
              [t('RowsExamined'), current.rowsExamined],
              [t('RowsProduced'), current.rowsProduced],
              [t('Filtered'), current.filtered === undefined ? undefined : format.number(current.filtered / 100, { style: 'percent', maximumFractionDigits: 2 })],
              [t('Cost'), current.cost],
              [t('Temporary'), current.temporary === undefined ? undefined : t(current.temporary ? 'Yes' : 'No')],
              [t('Filesort'), current.filesort === undefined ? undefined : t(current.filesort ? 'Yes' : 'No')],
          ]
        : [];
    return (
        <Tabs value={view} onValueChange={setView} activationMode="manual" className="min-h-0 flex-1 gap-0">
            <TabsList className="m-2 w-fit shrink-0">
                <TabsTrigger value="tree">{t('Tree')}</TabsTrigger>
                <TabsTrigger value="table">{t('TableView')}</TabsTrigger>
                <TabsTrigger value="json">{t('Raw')}</TabsTrigger>
            </TabsList>
            <TabsContent value="tree" className="min-h-0 overflow-auto p-3 pt-1">
                <PlanAssessment
                    result={result}
                    onSelect={id => {
                        setSelected(id);
                        document.getElementById(`${planId}-node-${id}`)?.scrollIntoView({ block: 'nearest' });
                    }}
                />
                {result.truncated && <p className="mb-2 text-sm text-muted-foreground">{t('Truncated')}</p>}
                {!current ? (
                    <p className="text-sm text-muted-foreground">{t('Unknown')}</p>
                ) : (
                    <div className="grid items-start gap-3 lg:grid-cols-2">
                        <div className="min-w-0 rounded-md border p-2">{renderChildren(null)}</div>
                        <dl className="grid min-w-0 grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 rounded-md border p-3 text-sm">
                            {metrics
                                .filter(([, value]) => value !== undefined && value !== '')
                                .map(([label, value]) => (
                                    <div key={label} className="contents">
                                        <dt className="text-muted-foreground">{label}</dt>
                                        <dd className="break-all font-mono">{typeof value === 'number' ? format.number(value) : value}</dd>
                                    </div>
                                ))}
                        </dl>
                    </div>
                )}
            </TabsContent>
            <TabsContent value="table" className="min-h-0 min-w-0 overflow-auto p-3 pt-1">
                <p className="mb-2 text-sm text-muted-foreground">{t('TableNotice')}</p>
                {table.isFetching ? (
                    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                        <LoaderCircle className="size-4 animate-spin" />
                        {t('Loading')}
                    </p>
                ) : table.isError ? (
                    <div className="space-y-2">
                        <Alert variant="destructive">
                            <AlertDescription>{t(`Errors.${planErrorReason(table.error)}`)}</AlertDescription>
                        </Alert>
                        <Button variant="outline" size="sm" onClick={() => void table.refetch()}>
                            {t('TableRetry')}
                        </Button>
                    </div>
                ) : table.data ? (
                    <>
                        {table.data.truncated && <p className="mb-2 text-sm text-muted-foreground">{t('TableTruncated')}</p>}
                        {table.data.rows.length > 0 ? (
                            <div className="rounded-md border">
                                <Table aria-label={t('TableView')} className="font-mono text-xs">
                                    <TableHeader className="bg-muted/50">
                                        <TableRow>
                                            {MYSQL_EXPLAIN_COLUMNS.map(column => (
                                                <TableHead key={column} scope="col">
                                                    {column}
                                                </TableHead>
                                            ))}
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {table.data.rows.map((row, rowIndex) => (
                                            <TableRow key={rowIndex}>
                                                {MYSQL_EXPLAIN_COLUMNS.map((column, index) => (
                                                    <TableCell key={column} className={column === 'Extra' ? 'min-w-56 whitespace-normal break-words' : undefined}>
                                                        {row[index] === null ? <span className="text-muted-foreground">NULL</span> : row[index]}
                                                    </TableCell>
                                                ))}
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        ) : !table.data.truncated ? (
                            <p className="text-sm text-muted-foreground">{t('TableEmpty')}</p>
                        ) : null}
                    </>
                ) : null}
            </TabsContent>
            <TabsContent value="json" className="min-h-0 overflow-auto p-3 pt-1">
                <pre className="rounded-md border bg-muted/40 p-3 font-mono text-xs">{result.rawJson}</pre>
            </TabsContent>
        </Tabs>
    );
}
