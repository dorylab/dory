'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { newTokenId } from '@dory/shared/id';
import type { AutomationView } from '@dory/shared/types/report-automation';
import type { ReportLayout, WorkDocumentContent } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Database, History, RefreshCw, TriangleAlert } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';

import { workRequest } from '@/lib/work-documents/client';
import { SelectItem } from '@/registry/new-york-v4/ui/select';
import { ReportQuery } from './report-query';
import { ReportSelect } from './report-select';
import { ReportLayoutView } from './report-layout-view';

const api = '/api/report-automation';
type Snapshot = { content: WorkDocumentContent; capturedAt: string };

type Props = { layout: ReportLayout; documentId: string; revision: number; content: WorkDocumentContent; busy?: boolean; onApplied?: (revision: number) => void };

export function ReportRefresh({ layout, documentId, revision, content, busy, onApplied }: Props) {
    const t = useTranslations('ReportRefresh');
    const editing = useWorkReportStage('P1');
    const organizationId = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const permissions = useOrganizationPermissions();
    const client = useQueryClient();
    const [request, setRequest] = useState<{ documentId: string; revision: number; requestId: string } | null>(null);
    const ui = useTranslations('ReportData');
    const schedule = useTranslations('ReportAutomation');
    const locale = useLocale();
    const [mode, setMode] = useState<'snapshot' | 'version'>('snapshot');
    const [selected, setSelected] = useState<Record<string, string>>({});
    const params = '?documentId=' + encodeURIComponent(documentId) + '&revision=' + revision;
    const options = useQuery({
        queryKey: ['report-automation', organizationId, params],
        queryFn: ({ signal }) => workRequest<AutomationView>(api + params, undefined, signal),
        enabled: request?.documentId === documentId,
        gcTime: 0,
        retry: false,
    });
    const sourcesAvailable = options.data?.sources ?? [];
    const bindings = sourcesAvailable.map(s => ({
        connectionId: s.connectionId,
        identityId: selected[s.connectionId] ?? (s.identities.length === 1 ? s.identities[0].id : undefined),
    }));
    const selectable = !!sourcesAvailable.length && bindings.every((b, i) => sourcesAvailable[i].identities.some(identity => identity.id === b.identityId));
    const snapshot = useMutation({
        mutationFn: (action: 'snapshot' | 'latest') =>
            workRequest<Snapshot>(api, {
                action,
                documentId,
                revision,
                ...(action === 'snapshot' ? { requestId: request?.requestId, previousId: options.data?.latest?.id ?? null, bindings } : {}),
            }),
        retry: false,
        gcTime: 0,
        onSettled: () => client.invalidateQueries({ queryKey: ['report-automation', organizationId] }),
    });
    const refresh = useMutation({
        mutationFn: (input: NonNullable<typeof request>) => executeActionClient<{ revision: number }>('report.refresh', input, { organizationId }),
        retry: false,
        onSuccess: async (saved, input) => {
            setRequest(null);
            toast.success(t('done'));
            if (input.documentId === documentId) onApplied?.(saved.revision);
            if (typeof BroadcastChannel !== 'undefined') {
                const channel = new BroadcastChannel(`report:${organization}:${input.documentId}`);
                channel.postMessage(saved.revision);
                channel.close();
            }
            await Promise.all([
                client.invalidateQueries({ queryKey: ['work-document', organization, input.documentId] }),
                client.invalidateQueries({ queryKey: ['work-documents', organization] }),
                client.invalidateQueries({ queryKey: ['report-edit-review', organization, input.documentId] }),
                client.invalidateQueries({ queryKey: ['data-agent', organization] }),
            ]);
        },
    });
    const ids = new Set(content.visuals.map(item => item.evidenceId));
    if (!ids.size || !permissions?.report?.write || !permissions.report.read || !permissions.connection?.read || !permissions.sql?.read || !permissions.data?.read) return null;
    const sources = content.evidence.filter(item => ids.has(item.artifactId));
    const unavailable = sources.length !== ids.size || ids.size > 20 || sources.some(item => !item.sql || item.attachmentSource || !item.connectionId);
    const stale = request?.revision !== revision;
    const pending = refresh.isPending || snapshot.isPending;
    const latest = options.data?.latest;
    const view = !stale && !snapshot.isError && snapshot.data;
    const error = refresh.error ?? snapshot.error;
    const version = mode === 'version';
    const choose = (next: typeof mode) => {
        snapshot.reset();
        refresh.reset();
        setMode(next);
    };

    return (
        <Dialog
            open={request?.documentId === documentId}
            onOpenChange={open => {
                if (pending) return;
                choose('snapshot');
                setSelected({});
                setRequest(open ? { documentId, revision, requestId: newTokenId() } : null);
            }}
        >
            <DialogTrigger asChild>
                <Button disabled={busy || refresh.isPending} size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" data-testid="report-refresh">
                    <RefreshCw className="size-3.5" />
                    {t('open')}
                </Button>
            </DialogTrigger>
            <DialogContent
                className={'flex max-h-[90dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 ' + (view ? 'sm:max-w-6xl' : 'sm:max-w-3xl')}
                onOpenAutoFocus={event => {
                    const title = (event.target as HTMLElement).querySelector<HTMLElement>('[data-slot="dialog-title"]');
                    if (title) {
                        event.preventDefault();
                        title.focus();
                    }
                }}
                showCloseButton={!pending}
            >
                <DialogHeader className="shrink-0 gap-2 border-b px-4 py-4 pe-12 text-start sm:px-6 sm:pe-12">
                    <DialogTitle tabIndex={-1} className="flex items-center gap-2 outline-none">
                        <RefreshCw className="size-4 text-muted-foreground" />
                        {view ? schedule('latest') : t('open')}
                    </DialogTitle>
                    <DialogDescription className="text-xs leading-5">
                        {view ? new Date(view.capturedAt).toLocaleString(locale) + ' · ' + schedule('review') : ui('summary', { count: ids.size, visuals: content.visuals.length })}
                    </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 min-w-0 overflow-y-auto px-4 sm:px-6">
                    {view ? (
                        <ReportLayoutView content={view.content} layout={layout} onGroup={() => {}} />
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-4">
                                <div className="inline-flex max-w-full flex-wrap gap-1 rounded-md bg-muted p-1">
                                    {(['snapshot', 'version'] as const).map(value => (
                                        <Button
                                            key={value}
                                            disabled={pending || (!editing && value === 'version')}
                                            size="sm"
                                            className="h-7 px-2 text-xs"
                                            variant={mode === value ? 'outline' : 'ghost'}
                                            aria-pressed={mode === value}
                                            onClick={() => choose(value)}
                                        >
                                            {ui(value)}
                                        </Button>
                                    ))}
                                </div>
                                {latest && (
                                    <Button className="h-7 gap-1.5 text-xs" disabled={pending || stale} size="sm" variant="ghost" onClick={() => snapshot.mutate('latest')}>
                                        <History className="size-3.5" />
                                        {schedule('latest')} ·{' '}
                                        {new Date(latest.capturedAt).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                    </Button>
                                )}
                            </div>
                            <p className="mt-2 text-xs leading-5 text-muted-foreground">{ui(version ? 'versionHint' : 'snapshotHint')}</p>
                            {!version && !options.isError && sourcesAvailable.length > 0 && (
                                <div className="mt-3 space-y-2">
                                    {sourcesAvailable.map((source, i) => (
                                        <div className="flex flex-wrap items-center gap-2 text-xs" key={source.connectionId}>
                                            <Database className="size-3.5 text-muted-foreground" />
                                            <span className="min-w-0 flex-1 truncate font-medium">{source.name}</span>
                                            <ReportSelect
                                                aria-label={source.name}
                                                disabled={pending}
                                                value={bindings[i].identityId === undefined ? '' : 'id:' + bindings[i].identityId}
                                                onValueChange={value => setSelected(prev => ({ ...prev, [source.connectionId]: value.slice(3) }))}
                                                className="max-w-full text-xs"
                                            >
                                                <SelectItem value="__none" disabled>
                                                    {schedule('identity')}
                                                </SelectItem>
                                                {source.identities.map(item => (
                                                    <SelectItem key={item.id} value={'id:' + item.id}>
                                                        {item.name || schedule('local')}
                                                    </SelectItem>
                                                ))}
                                            </ReportSelect>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="my-4 min-w-0 divide-y overflow-hidden rounded-lg border">
                                {sources.map((item, i) => {
                                    const titles = content.visuals
                                        .filter(v => v.evidenceId === item.artifactId)
                                        .map(v => v.title)
                                        .filter(Boolean);
                                    return (
                                        <details key={item.artifactId} className="group/query min-w-0" name={'refresh-' + documentId}>
                                            <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-3 text-sm hover:bg-muted/45 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                                                <span className="text-xs tabular-nums text-muted-foreground">{String(i + 1).padStart(2, '0')}</span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="block font-medium wrap-anywhere">{titles.join(' · ') || item.title}</span>
                                                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                                                        {[item.connectionName, item.sourceDatabaseName, item.title].filter(Boolean).join(' / ')}
                                                    </span>
                                                </span>
                                                <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open/query:rotate-180" />
                                            </summary>
                                            {item.sql && (
                                                <div className="px-3 pb-3">
                                                    <ReportQuery sql={item.sql} />
                                                </div>
                                            )}
                                        </details>
                                    );
                                })}
                            </div>
                            {unavailable && <p className="pb-4 text-sm text-muted-foreground">{t('unavailable')}</p>}
                            {!version && !unavailable && (options.isError || options.data?.unavailable) && (
                                <p className="pb-4 text-sm text-muted-foreground">{options.isError ? schedule('error') : schedule('unsupported')}</p>
                            )}
                            {stale && (
                                <p className="pb-4 text-sm text-destructive" role="alert">
                                    {t('changed')}
                                </p>
                            )}
                            {error && (
                                <div role="alert" className="mb-4 flex items-start gap-2 text-sm text-destructive">
                                    <TriangleAlert className="size-4 shrink-0" />
                                    <span>
                                        {ui('retained')} {error.message}
                                    </span>
                                </div>
                            )}
                        </>
                    )}
                </div>
                <DialogFooter className="shrink-0 border-t px-4 py-3 sm:px-6">
                    {view ? (
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                snapshot.reset();
                                setRequest({ documentId, revision, requestId: newTokenId() });
                            }}
                        >
                            {schedule('back')}
                        </Button>
                    ) : (
                        <>
                            <Button size="sm" variant="outline" disabled={pending} onClick={() => setRequest(null)}>
                                {t('cancel')}
                            </Button>
                            <Button
                                size="sm"
                                data-testid="report-refresh-confirm"
                                disabled={busy || stale || unavailable || pending || (!version && (!selectable || options.isError || options.isFetching))}
                                onClick={() => {
                                    if (request) {
                                        if (version) refresh.mutate(request);
                                        else snapshot.mutate('snapshot');
                                    }
                                }}
                            >
                                {pending && <RefreshCw className="size-4 animate-spin" />}
                                {pending ? t('running') : version ? t('run') : ui('snapshot')}
                            </Button>
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
