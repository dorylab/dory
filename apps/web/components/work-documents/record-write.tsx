import { Clock3, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { WorkVerification, WorkWriteBatchStatus } from '@dory/shared/types/work-write';
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from '@/registry/new-york-v4/ui/trace';
import { WriteTrace } from './write-trace';
import { cn } from '@dory/web-utils';

function isObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Keep targets separate from record fields, even when both contain an 'id' or 'version'.
function reviewFields(raw: string, table: string) {
    try {
        const input: unknown = JSON.parse(raw);
        if (!isObject(input) || input.table !== table || JSON.stringify(input) !== raw) return;
        const { values, ...target } = input;
        if (values !== undefined && !isObject(values)) return;
        const keys = Object.entries(target).filter(([key]) => key !== 'table');
        const fields = Object.entries(values ?? {});
        if (keys.length + fields.length > 0 && keys.length + fields.length <= 50) return { keys, fields };
    } catch {
        // Older drivers can submit a different payload. Always show the original in that case.
    }
}

export function RecordInputs({ raw, table }: { raw: string; table: string }) {
    const t = useTranslations('WorkWrites');
    const review = reviewFields(raw, table);
    const original = (
        <pre dir="ltr" className="max-h-60 overflow-auto rounded-lg bg-muted/50 p-3 text-xs leading-5 whitespace-pre-wrap break-all">
            {raw}
        </pre>
    );
    return (
        <div className="mx-4 mb-3 space-y-2">
            {review ? (
                <>
                    <div dir="ltr" className="max-h-64 divide-y overflow-auto rounded-lg border text-xs">
                        {review.keys.length > 0 && (
                            <dl className="flex flex-wrap gap-x-5 gap-y-1 bg-muted/40 px-3 py-2">
                                {review.keys.map(([key, value]) => (
                                    <div key={key} className="flex min-w-0 gap-2 wrap-anywhere">
                                        <dt className="text-muted-foreground">{key}</dt>
                                        <dd className="font-mono whitespace-pre-wrap">{JSON.stringify(value)}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                        {review.fields.length > 0 && (
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 px-3 py-2.5 @sm:grid-cols-2 @2xl:grid-cols-3">
                                {review.fields.map(([key, value]) => (
                                    <div key={key} className="min-w-0 space-y-0.5 whitespace-pre-wrap wrap-anywhere">
                                        <dt className="text-muted-foreground">{key}</dt>
                                        <dd className="font-mono text-[13px]">{JSON.stringify(value)}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </div>
                    <TraceCollapsible>
                        <TraceCollapsibleTrigger className="text-xs">{t('viewPayload')}</TraceCollapsibleTrigger>
                        <TraceCollapsibleContent>{original}</TraceCollapsibleContent>
                    </TraceCollapsible>
                </>
            ) : (
                original
            )}
        </div>
    );
}

export function RecordWrite({
    connection,
    table,
    operation,
    status,
    affected,
    check,
    reason,
    warnings,
}: {
    connection: string;
    table: string;
    operation: string;
    status: WorkWriteBatchStatus;
    affected?: number;
    check?: WorkVerification;
    reason?: string;
    warnings?: number;
}) {
    const t = useTranslations('WorkWrites');
    const label = operation === 'insert' || operation === 'update' || operation === 'delete' ? t('operations.' + operation) : operation.replaceAll('_', ' ') || t('studioChange');
    const title = [label, table].filter(Boolean).join(' ');
    if (status === 'pending')
        return (
            <div className="min-w-0 px-4 py-3">
                <div className="flex items-center gap-2 font-medium wrap-anywhere">
                    <Clock3 aria-hidden className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    {title}
                </div>
                <div className="ml-6 text-xs text-muted-foreground wrap-anywhere">
                    {connection} · {t('estimateUnknown')}
                </div>
            </div>
        );
    const warning = check?.status === 'mismatch' || check?.status === 'inconclusive';
    const Review = warning ? ShieldAlert : check?.status === 'checking' ? Clock3 : ShieldCheck;
    const outcome = [t(status), title, affected !== undefined ? t('rowImpact', { count: affected }) : null].filter(Boolean).join(' · ');
    return (
        <WriteTrace status={status} title={outcome} expanded={warning || check?.status === 'checking' || !!warnings || undefined}>
            <div className="text-xs text-muted-foreground wrap-anywhere">{connection}</div>
            {reason && <p className="text-sm text-destructive">{t('reasons.' + reason)}</p>}
            {!!warnings && <p className="text-sm text-destructive">{t('warnings', { count: warnings })}</p>}
            {check && (
                <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1  text-xs leading-5">
                    <div className={cn('flex items-start gap-2 text-[13px]', warning && 'text-destructive')}>
                        <Review aria-hidden className={cn('mt-0.5 size-4 shrink-0', !warning && 'text-primary')} />
                        {t(check.status === 'matched' && operation === 'delete' ? 'verifiedDelete' : `verification.${check.status}`)}
                    </div>
                    {check.status !== 'checking' && (
                        <span className="ms-auto text-muted-foreground wrap-anywhere">
                            {check.model ? t(warning ? 'reviewedBy' : 'modelCheck', { model: check.model }) : t('directCheck')}
                        </span>
                    )}
                </div>
            )}
        </WriteTrace>
    );
}
