'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ReportMetrics } from '@dory/shared/types/report-metrics';
import { Activity, RefreshCw } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogDescription, DialogTitle, DialogContent, DialogTrigger, DialogHeader } from '@/registry/new-york-v4/ui/dialog';

function Metric({ label, value, note }: { label: string; value: string; note: string }) {
    return (
        <div className="space-y-1 rounded-lg border p-3">
            <dt className="text-sm font-medium">{label}</dt>
            <dd className="text-base font-semibold tabular-nums">{value}</dd>
            <dd className="text-xs leading-relaxed text-muted-foreground">{note}</dd>
        </div>
    );
}

function Summary({ data }: { data: ReportMetrics }) {
    const t = useTranslations('ReportMetrics');
    const locale = useLocale();
    const { reports, saves, queue, filters, refresh, delivery } = data;
    const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    const rate = reports.created ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(reports.reopened / reports.created) : '';
    const empty = t('empty');
    return (
        <>
            <p className="text-xs text-muted-foreground">
                {dates.format(new Date(data.since))} – {dates.format(new Date(data.until))}
            </p>
            <dl className="grid gap-3 sm:grid-cols-2" data-testid="report-metrics">
                <Metric label={t('reopen')} value={reports.created ? t('rate', { ...reports, rate }) : empty} note={t('reopenNote')} />
                <Metric label={t('save')} value={saves.attempts ? t('saveValue', saves) : empty} note={t('saveNote')} />
                {queue && <Metric label={t('queue')} value={queue.items ? t('queueValue', queue) : empty} note={t('queueNote')} />}
                <Metric label={t('filter')} value={filters.attempts ? t('filterValue', filters) : empty} note={t('filterNote')} />
                <Metric
                    label={t('refresh')}
                    value={
                        refresh.runs && refresh.meanSeconds !== null && refresh.maxSeconds !== null
                            ? t('refreshValue', { runs: refresh.runs, mean: refresh.meanSeconds, max: refresh.maxSeconds })
                            : empty
                    }
                    note={t('refreshNote')}
                />
                <Metric label={t('delivery')} value={delivery.attempts ? t('deliveryValue', delivery) : empty} note={t('deliveryNote')} />
            </dl>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('privacy')}</p>
        </>
    );
}

export function ReportMetricsButton() {
    const t = useTranslations('ReportMetrics');
    const organizationId = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    const [open, setOpen] = useState(false);
    const allowed = !access.isError && !!access.data?.permissions.report?.read;
    const query = useQuery({
        queryKey: ['report-metrics', organizationId, access.data?.userId, access.data?.sourceScope?.read, !!access.data?.permissions.work?.read, open],
        queryFn: async ({ signal }) => {
            const response = await fetch('/api/report-metrics', { signal, headers: { 'x-dory-organization-id': organizationId }, cache: 'no-store' });
            if (!response.ok) throw new Error('Metrics unavailable');
            return (await response.json()) as ReportMetrics;
        },
        enabled: open && allowed,
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
    });
    if (!allowed) return null;
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button type="button" size="sm" variant="outline">
                    <Activity />
                    {t('title')}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t('title')}</DialogTitle>
                    <DialogDescription>{t('scope')}</DialogDescription>
                </DialogHeader>
                {query.isError ? (
                    <p role="alert" className="text-sm text-destructive">
                        {t('failed')}
                    </p>
                ) : query.data ? (
                    <Summary data={query.data} />
                ) : (
                    <p role="status" className="text-sm text-muted-foreground">
                        {t('loading')}
                    </p>
                )}
                <Button type="button" size="sm" variant="outline" className="justify-self-end" disabled={query.isFetching} onClick={() => void query.refetch()}>
                    <RefreshCw className={query.isFetching ? 'animate-spin' : undefined} />
                    {t('reload')}
                </Button>
            </DialogContent>
        </Dialog>
    );
}
