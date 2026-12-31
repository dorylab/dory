import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Ban, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock3, LoaderCircle, Minus, TimerOff } from 'lucide-react';
import { cn } from '@dory/web-utils';
import type { WorkWriteBatch, WorkWriteBatchStatus, WorkWriteStep } from '@dory/shared/types/work-write';

import { TraceSql } from '@/components/agent-runs/trace-sql';
import { displayWriteTable, stepStatus } from '@/lib/chat-context/approval-display';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine } from '@/registry/new-york-v4/ui/trace';

type Status = WorkWriteBatchStatus | 'queued' | 'skipped';
const icons = {
    pending: Clock3,
    queued: Clock3,
    running: LoaderCircle,
    success: CircleCheck,
    rejected: Ban,
    expired: TimerOff,
    failed: CircleX,
    unknown: CircleHelp,
    skipped: Minus,
};

function Operation({ status, title }: { status: Status; title: ReactNode }) {
    const Icon = icons[status];
    return (
        <TraceLine
            status={status === 'failed' ? 'error' : status === 'running' ? 'running' : undefined}
            className={cn('items-start leading-5', !['skipped', 'queued', 'rejected', 'expired'].includes(status) && 'font-medium text-foreground')}
        >
            <TraceIcon
                className={cn(
                    'mt-0.5',
                    status === 'running' && 'animate-spin motion-reduce:animate-none',
                    status === 'success' && 'text-emerald-600 dark:text-emerald-400',
                    (status === 'unknown' || status === 'pending') && 'text-amber-600 dark:text-amber-400',
                )}
            >
                <Icon />
            </TraceIcon>
            <span className="min-w-0 whitespace-normal wrap-anywhere">{title}</span>
        </TraceLine>
    );
}

export function WriteTrace({
    status,
    title,
    children,
    testId,
    expanded,
}: {
    status: WorkWriteBatchStatus;
    title: ReactNode;
    children?: ReactNode;
    testId?: 'work-write-batch' | 'work-action-approval';
    expanded?: boolean;
}) {
    const summary = <Operation status={status} title={title} />;
    return (
        <Trace data-testid={testId} data-state={status} className="py-1">
            {children ? (
                <TraceCollapsible key={status} defaultOpen={expanded ?? ['failed', 'unknown', 'running'].includes(status)}>
                    <TraceCollapsibleTrigger>{summary}</TraceCollapsibleTrigger>
                    <TraceCollapsibleContent className="[&>[data-slot]]:border-0 [&>[data-slot]]:pl-[17px]">
                        <div className="min-w-0 space-y-2 text-sm">{children}</div>
                    </TraceCollapsibleContent>
                </TraceCollapsible>
            ) : (
                summary
            )}
        </Trace>
    );
}

type Translate = ReturnType<typeof useTranslations<'WorkWrites'>>;
function describe(t: Translate, step: Pick<WorkWriteStep, 'kind' | 'table' | 'affected'>, status: Status) {
    const table = displayWriteTable(step.table);
    const { kind, affected } = step;
    const dml = kind === 'insert' || kind === 'update' || kind === 'delete';
    if (dml) {
        if (status === 'success' && affected !== undefined) return t('Trace.' + kind + 'Success', { table, count: affected });
        if (status === 'failed') return t('Trace.' + kind + 'Failed', { table });
        if (status === 'rejected') return t('Trace.' + kind + 'Rejected', { table });
    }
    const verb = t.has('operations.' + kind) ? t('operations.' + kind) : kind.replace(/^workWrite_/, '').replaceAll('_', ' ');
    const label = dml ? t('Trace.' + kind, { table }) : [verb, table].filter(Boolean).join(' ');
    return status === 'pending' ? label : [status === 'unknown' ? t('Trace.unknown') : t(status), label].join(' · ');
}

function SqlDetails({ sql, hidden }: { sql: string; hidden: boolean }) {
    const t = useTranslations('WorkWrites.Trace');
    const [open, setOpen] = useState(false);
    if (!sql) return null;
    if (!hidden) return <TraceSql sql={sql} />;
    return (
        <div className="min-w-0 space-y-1.5">
            <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
                {t(open ? 'hideSql' : 'viewSql')}
            </Button>
            {open && <TraceSql sql={sql} />}
        </div>
    );
}

function StepDetail({ step, status, multiple }: { step: WorkWriteStep; status: Status; multiple: boolean }) {
    const t = useTranslations('WorkWrites');
    const failed = status === 'failed' || status === 'unknown';
    return (
        <div className="min-w-0 space-y-1.5">
            {multiple && <Operation status={status} title={describe(t, step, status)} />}
            <div className={cn('min-w-0 space-y-2', multiple && 'ml-6')}>
                {(step.reason || status === 'unknown') && (
                    <p className={cn('text-[13px]', status === 'failed' && 'text-destructive')}>{t('reasons.' + (status === 'unknown' ? 'unknown' : step.reason))}</p>
                )}
                {failed && step.affected !== undefined && <p className="text-xs">{t('rowImpact', { count: step.affected })}</p>}
                {!!step.warnings && (
                    <p className="flex items-center gap-1 text-xs text-destructive">
                        <CircleAlert className="size-3.5" aria-hidden />
                        {t('warnings', { count: step.warnings })}
                    </p>
                )}
                <SqlDetails sql={step.sql} hidden={multiple || failed} />
            </div>
        </div>
    );
}

export function SqlReview({ batch }: { batch: WorkWriteBatch }) {
    const t = useTranslations('WorkWrites');
    return (
        <>
            <div className="space-y-1">
                {batch.steps.length === 1 && <Operation status="pending" title={describe(t, batch.steps[0], 'pending')} />}
                <div className={cn('text-xs leading-5 text-muted-foreground wrap-anywhere', batch.steps.length === 1 && 'ml-6')}>
                    <bdi>{batch.connection}</bdi> · {t('Trace.statements', { count: batch.steps.length })}
                    {batch.steps.length === 1 && batch.steps[0].estimate !== undefined && batch.steps[0].estimate !== 1 && (
                        <> · {t('estimate', { count: batch.steps[0].estimate })}</>
                    )}
                </div>
            </div>
            {batch.steps.map((step, i) => (
                <div key={i} className="min-w-0 space-y-2">
                    {batch.steps.length > 1 && (
                        <Operation
                            status="pending"
                            title={
                                <>
                                    {i + 1}. {describe(t, step, 'pending')}
                                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                                        {step.estimate === undefined ? t('estimateUnknown') : t('estimate', { count: step.estimate })}
                                    </span>
                                </>
                            }
                        />
                    )}
                    <TraceSql sql={step.sql} />
                    {step.params.length > 0 && (
                        <div dir="ltr" className="flex max-h-44 flex-wrap gap-x-4 gap-y-1 overflow-auto px-1 font-mono text-xs leading-5">
                            {step.params.map((value, index) => (
                                <code className="min-w-0 whitespace-pre-wrap wrap-anywhere" key={index}>
                                    <span className="text-muted-foreground">
                                        <bdi>{step.paramLabels?.[index] ?? '#' + (index + 1)}</bdi> ={' '}
                                    </span>
                                    <bdi>{JSON.stringify(value)}</bdi>
                                </code>
                            ))}
                        </div>
                    )}
                </div>
            ))}
        </>
    );
}

export function BatchTrace({ batch }: { batch: WorkWriteBatch }) {
    const t = useTranslations('WorkWrites');
    const { steps, status, connection } = batch;
    if (!steps.length || status === 'rejected' || status === 'expired') {
        const summary = status === 'rejected' ? batch.rejectedSummary : null;
        const title =
            summary?.length === 1
                ? describe(t, summary[0], status)
                : [t(status), summary?.length ? t('Trace.statements', { count: summary.length }) : connection].filter(Boolean).join(' · ');
        return (
            <WriteTrace status={status} testId="work-write-batch" title={title}>
                {summary && summary.length > 1
                    ? summary.map((step, i) => (
                          <div className="wrap-anywhere" key={i}>
                              {i + 1}. {describe(t, step, 'pending')}
                          </div>
                      ))
                    : null}
            </WriteTrace>
        );
    }
    const multiple = steps.length > 1;
    const partial = status === 'failed' && steps.some(step => step.status === 'success' || (step.affected ?? 0) > 0);
    const title = multiple
        ? [t('Trace.statements', { count: steps.length }), partial ? t('Trace.partialSuccess') : status === 'unknown' ? t('Trace.unknown') : t(status)].join(' · ')
        : describe(t, steps[0], status);
    return (
        <WriteTrace status={status} testId="work-write-batch" title={title} expanded={steps.some(step => !!step.warnings) || undefined}>
            <div className="text-xs text-muted-foreground wrap-anywhere">
                <bdi>{connection}</bdi>
            </div>
            {steps.map((step, i) => (
                <StepDetail key={i} step={step} status={multiple ? stepStatus(step, status) : status} multiple={multiple} />
            ))}
        </WriteTrace>
    );
}
