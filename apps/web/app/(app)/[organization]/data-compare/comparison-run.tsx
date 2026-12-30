'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { executeActionClient } from '@/lib/actions/client';
import { MAX_COLUMNS, MAX_SCAN_ROWS, type DataCompareEndpoint, type DataComparePlan, type DataCompareResult } from '@/lib/data-compare/schema';
import { Alert, AlertDescription } from '@/registry/new-york-v4/ui/alert';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

const budgets = [100, 1000, MAX_SCAN_ROWS];
type ComparisonProps = { source: DataCompareEndpoint; target: DataCompareEndpoint; organizationId: string };

function CompareError({ error }: { error: Error }) {
    const t = useTranslations('DataCompare');
    const details = 'details' in error ? error.details : null;
    const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : null;
    const message = typeof reason === 'string' ? reason : '';
    const key = ['UnsupportedServer', 'UnsupportedTable', 'UnsupportedKey', 'UnsupportedValue', 'Timeout', 'Busy', 'SameTable'].includes(message) ? message : 'ReadFailed';
    return (
        <Alert variant="destructive">
            <AlertDescription>{t(key)}</AlertDescription>
        </Alert>
    );
}

export function ComparisonRun(props: ComparisonProps) {
    const t = useTranslations('DataCompare');
    const { organizationId, source, target } = props;
    const plan = useQuery({
        queryKey: ['data-compare', 'plan', organizationId, source, target],
        queryFn: ({ signal }) => executeActionClient<DataComparePlan>('comparison.dataPlan', { source, target }, { organizationId, signal }),
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });
    if (plan.isPending)
        return (
            <p role="status" className="text-sm text-muted-foreground">
                {t('loading')}
            </p>
        );
    if (plan.isError)
        return (
            <>
                <CompareError error={plan.error} />
                <Button variant="outline" onClick={() => void plan.refetch()}>
                    {t('retry')}
                </Button>
            </>
        );
    return <RunForm {...props} plan={plan.data} />;
}

function RunForm({ source, target, organizationId, plan }: ComparisonProps & { plan: DataComparePlan }) {
    const t = useTranslations('DataCompare');
    const format = useFormatter();
    const [columns, setColumns] = useState(() =>
        plan.columns
            .filter(column => column.supported)
            .slice(0, MAX_COLUMNS)
            .map(column => column.name),
    );
    const [limit, setLimit] = useState(MAX_SCAN_ROWS);
    const controllerRef = useRef<AbortController | null>(null);
    const [canceled, setCanceled] = useState(false);
    const run = useMutation({
        gcTime: 0,
        retry: false,
        mutationFn: (signal: AbortSignal) => executeActionClient<DataCompareResult>('comparison.dataRun', { source, target, columns, limit }, { organizationId, signal }),
    });
    useEffect(() => () => controllerRef.current?.abort(), []);

    function submit() {
        if (controllerRef.current) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setCanceled(false);
        run.mutate(controller.signal, {
            onSettled: () => {
                controllerRef.current = null;
            },
        });
    }

    return (
        <>
            <section className="space-y-4 rounded-xl border bg-card p-5">
                <div className="space-y-1">
                    <h2 className="font-semibold">{t('options')}</h2>
                    <p className="text-sm text-muted-foreground">
                        {t('primaryKey')}: <span className="font-mono text-foreground">{plan.primaryKey.join(', ')}</span>
                    </p>
                    <p className="text-sm text-muted-foreground">{t('snapshotNotice')}</p>
                </div>
                {plan.columns.length > 0 && (
                    <div className="space-y-2">
                        <h3 className="text-sm font-medium">{t('columns', { count: columns.length, max: MAX_COLUMNS })}</h3>
                        <div className="grid max-h-56 gap-2 overflow-auto rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3">
                            {plan.columns.map(column => (
                                <label key={column.name} className="flex min-w-0 items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={columns.includes(column.name)}
                                        disabled={run.isPending || !column.supported || (!columns.includes(column.name) && columns.length >= MAX_COLUMNS)}
                                        onCheckedChange={checked => {
                                            run.reset();
                                            setCanceled(false);
                                            setColumns(prev => (checked === true ? [...prev, column.name] : prev.filter(name => name !== column.name)));
                                        }}
                                    />
                                    <span className="min-w-0 truncate" title={column.name}>
                                        {column.name}
                                    </span>
                                    {!column.supported && <Badge variant="outline">{t('unsupportedColumn')}</Badge>}
                                </label>
                            ))}
                        </div>
                    </div>
                )}
                <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="space-y-2">
                        <Label htmlFor="data-compare-limit">{t('budget')}</Label>
                        <Select
                            value={String(limit)}
                            onValueChange={value => {
                                if (value === null) return;
                                run.reset();
                                setCanceled(false);
                                setLimit(Number(value));
                            }}
                            disabled={run.isPending}
                        >
                            <SelectTrigger id="data-compare-limit" className="w-40">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {budgets.map(size => (
                                    <SelectItem key={size} value={String(size)}>
                                        {format.number(size)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="flex gap-2">
                        {run.isPending && (
                            <Button
                                variant="outline"
                                disabled={canceled}
                                onClick={() => {
                                    setCanceled(true);
                                    controllerRef.current?.abort();
                                }}
                            >
                                {t('cancel')}
                            </Button>
                        )}
                        <Button onClick={submit} disabled={run.isPending}>
                            {run.isPending && <Loader2 className="size-4 animate-spin" />}
                            {t(run.isPending ? 'running' : 'run')}
                        </Button>
                    </div>
                </div>
            </section>
            {canceled && (
                <p role="status" className="text-sm text-muted-foreground">
                    {t('canceled')}
                </p>
            )}
            {!canceled && run.isError && <CompareError error={run.error} />}
            {!canceled && run.data && <ComparisonResult result={run.data} />}
        </>
    );
}

function ComparisonResult({ result }: { result: DataCompareResult }) {
    const t = useTranslations('DataCompare');
    const format = useFormatter();
    const total = result.changed + result.sourceOnly + result.targetOnly;
    const [filter, setFilter] = useState('all');
    const details = filter === 'all' ? result.details : result.details.filter(detail => detail.kind === filter);
    return (
        <section className="space-y-4 rounded-xl border bg-card p-5" aria-live="polite">
            <h2 className="font-semibold">{t('results')}</h2>
            <Alert>
                <AlertDescription>{t(result.coverage === 'limited' ? 'limited' : total ? 'full' : result.excludedColumns.length ? 'equalSelected' : 'equal')}</AlertDescription>
            </Alert>
            <p className="text-sm text-muted-foreground">{t('scanned', { source: result.scannedSource, target: result.scannedTarget })}</p>
            {result.excludedColumns.length > 0 && (
                <p className="text-sm text-muted-foreground">
                    {t('excluded')}: <span className="break-all font-mono">{result.excludedColumns.join(', ')}</span>
                </p>
            )}
            <dl className="grid gap-2 sm:grid-cols-3">
                {(['sourceOnly', 'targetOnly', 'changed'] as const).map(kind => (
                    <div key={kind} className="rounded-lg border bg-muted/40 p-3">
                        <dt className="text-sm text-muted-foreground">{t(kind)}</dt>
                        <dd className="text-xl font-semibold tabular-nums">{format.number(result[kind])}</dd>
                    </div>
                ))}
            </dl>
            {total > result.details.length && <p className="text-sm text-muted-foreground">{t('detailLimit', { count: result.detailLimit })}</p>}
            {total > 0 && (
                <div className="space-y-2">
                    <Label htmlFor="data-compare-filter">{t('filter')}</Label>
                    <Select value={filter} onValueChange={value => value !== null && setFilter(value)}>
                        <SelectTrigger id="data-compare-filter" className="w-48">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {['all', 'sourceOnly', 'targetOnly', 'changed'].map(kind => (
                                <SelectItem key={kind} value={kind}>
                                    {t(kind)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    {!details.length && <p className="text-sm text-muted-foreground">{t('noDetails')}</p>}
                    {details.map((detail, index) => (
                        <article key={index} className="space-y-2 rounded-md border p-3 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline">{t(detail.kind)}</Badge>
                                {detail.key.map((key, i) => (
                                    <div key={result.primaryKey[i]} className="flex min-w-0 flex-wrap items-baseline gap-1">
                                        <span className="text-muted-foreground">{result.primaryKey[i]}:</span>
                                        <Value {...key} />
                                    </div>
                                ))}
                            </div>
                            {detail.fields.length > 0 && (
                                <div className="overflow-auto">
                                    <table className="w-full text-left text-xs">
                                        <thead>
                                            <tr>
                                                <th className="p-2">{t('field')}</th>
                                                <th className="p-2">{t('source')}</th>
                                                <th className="p-2">{t('target')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {detail.fields.map(field => (
                                                <tr key={field.name} className="border-t">
                                                    <th scope="row" className="p-2 font-mono font-medium">
                                                        {field.name}
                                                    </th>
                                                    <td className="p-2">
                                                        <Value {...field.source} />
                                                    </td>
                                                    <td className="p-2">
                                                        <Value {...field.target} />
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </article>
                    ))}
                </div>
            )}
        </section>
    );
}

function Value({ value, truncated }: { value: string | null; truncated: boolean }) {
    return (
        <code className="break-all whitespace-pre-wrap">
            {value === null ? 'NULL' : JSON.stringify(value)}
            {truncated ? '…' : ''}
        </code>
    );
}
