'use client';

import { useEffect, useId, useMemo, useRef } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { ListFilter, LoaderCircle, X } from 'lucide-react';
import type { DeliveryPreview } from '@dory/shared/types/report-automation';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { workRequest, WorkRequestError } from '@/lib/work-documents/client';
import type { InboxEntry } from '@/lib/work-documents/report-inbox';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DeliveryPreviewContent } from './report-automation';

type Props = {
    entries: InboxEntry[];
    unreadOnly: boolean;
    onUnreadOnlyChange: (value: boolean) => void;
};

function readError(error: Error) {
    if (error instanceof WorkRequestError) {
        if ([401, 403, 404, 410].includes(error.status)) return 'unavailable';
        if (error.status === 409) return 'changed';
    }
    return 'failed';
}

const entryKey = (entry: InboxEntry) => entry.jobId + '/' + entry.runId;

export function ReportInbox({ entries, unreadOnly, onUnreadOnlyChange }: Props) {
    const t = useTranslations('ReportInbox');
    const locale = useLocale();
    const org = useOrganizationId();
    const client = useQueryClient();
    const preview = useRef<HTMLElement>(null);
    const mutationKey = ['report-inbox-read', org, useId()];
    const visible = unreadOnly ? entries.filter(entry => !entry.readAt) : entries;
    const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
    function time(entry: InboxEntry) {
        const value = date.format(new Date(entry.time));
        return entry.scheduled ? t('scheduled', { time: value }) : value;
    }

    // The mutation observer follows the last click. Older responses can refresh counts but cannot replace the preview.
    const read = useMutation({
        mutationKey,
        mutationFn: ({ jobId, runId, updatedAt }: InboxEntry) =>
            workRequest<{ preview: DeliveryPreview }>('/api/report-automation', { action: 'read', id: jobId, runId, expected: updatedAt }),
        networkMode: 'always',
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
        onSettled: (_, error) => {
            if (!error || readError(error) !== 'failed') void client.invalidateQueries({ queryKey: ['report-automation', org] });
        },
    });
    const pending = useMutationState({
        filters: { mutationKey, status: 'pending' },
        select: mutation => entryKey(mutation.state.variables as InboxEntry),
    });
    const { variables, reset } = read;
    const selected = variables && entries.find(entry => entry.jobId === variables.jobId && entry.runId === variables.runId);
    const error = read.error && readError(read.error);
    // Keep the last unread item open after it leaves the filter, but discard content as soon as the underlying delivery disappears.
    useEffect(() => {
        if (variables && !selected && error !== 'unavailable') reset();
    }, [variables, selected, error, reset]);
    useEffect(() => {
        if (variables) preview.current?.scrollIntoView({ block: 'nearest' });
    }, [variables]);

    const showPreview = !!selected || error === 'unavailable';
    return (
        <section className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{t('recent')}</h3>
                <Button
                    data-testid="report-inbox-unread-only"
                    type="button"
                    size="sm"
                    variant={unreadOnly ? 'secondary' : 'outline'}
                    aria-pressed={unreadOnly}
                    onClick={() => onUnreadOnlyChange(!unreadOnly)}
                >
                    <ListFilter />
                    {t('unreadOnly')}
                </Button>
            </div>
            <div className={showPreview ? 'grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : undefined}>
                <div className="min-w-0 rounded-lg border">
                    {!visible.length ? (
                        <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-sm text-muted-foreground">
                            <p role="status">{t(unreadOnly ? 'caughtUp' : 'empty')}</p>
                            {unreadOnly && (
                                <Button data-testid="report-inbox-show-all" type="button" size="sm" variant="outline" onClick={() => onUnreadOnlyChange(false)}>
                                    {t('showAll')}
                                </Button>
                            )}
                        </div>
                    ) : (
                        <ul className="divide-y">
                            {visible.map(entry => (
                                <li key={entryKey(entry)} className="p-1">
                                    <Button
                                        type="button"
                                        data-testid="report-inbox-item"
                                        data-read={!!entry.readAt}
                                        data-job-id={entry.jobId}
                                        data-run-id={entry.runId}
                                        variant={entry === selected ? 'secondary' : 'ghost'}
                                        className="h-auto w-full justify-between px-3 py-2 text-start whitespace-normal"
                                        aria-expanded={entry === selected}
                                        disabled={pending.includes(entryKey(entry))}
                                        onClick={() => read.mutate(entry)}
                                    >
                                        <span className="min-w-0 space-y-1 wrap-anywhere">
                                            <span className="block">{entry.name}</span>
                                            <time dateTime={entry.time} className="block text-xs font-normal text-muted-foreground">
                                                {time(entry)}
                                            </time>
                                        </span>
                                        <Badge variant={entry.readAt ? 'outline' : 'default'}>{t(entry.readAt ? 'read' : 'unread')}</Badge>
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {showPreview && (
                    <section ref={preview} data-testid="report-inbox-preview" className="order-first min-w-0 space-y-2 text-sm wrap-anywhere lg:sticky lg:top-0 lg:order-last">
                        <div className="flex items-start justify-between gap-2">
                            {selected && error !== 'unavailable' && (
                                <div className="min-w-0 space-y-1">
                                    <h4 className="font-medium">{selected.name}</h4>
                                    <time className="block text-xs text-muted-foreground" dateTime={selected.time}>
                                        {time(selected)}
                                    </time>
                                </div>
                            )}
                            <Button data-testid="report-inbox-close" type="button" className="ms-auto" size="icon-sm" variant="ghost" aria-label={t('close')} onClick={reset}>
                                <X />
                            </Button>
                        </div>
                        {read.isPending && (
                            <p role="status" className="flex items-center gap-2 text-muted-foreground">
                                <LoaderCircle className="size-4 animate-spin" />
                                {t('loading')}
                            </p>
                        )}
                        {error && (
                            <div role="alert" className="space-y-2">
                                <p>{t(error)}</p>
                                {selected && error !== 'unavailable' && (
                                    <Button type="button" variant="outline" size="sm" onClick={() => read.mutate(selected)}>
                                        {t('retry')}
                                    </Button>
                                )}
                            </div>
                        )}
                        {selected && read.data && <DeliveryPreviewContent data={read.data.preview} />}
                    </section>
                )}
            </div>
        </section>
    );
}
