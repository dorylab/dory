'use client';
import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import {
    CalendarClock,
    Bell,
    CircleCheck,
    Clock3,
    Pause,
    Play,
    Trash2,
    TriangleAlert,
    ChevronDown,
    History,
    RefreshCw,
    SlidersHorizontal,
    UserRound,
    Building2,
    LoaderCircle,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { isDesktopRuntime } from '@dory/shared/runtime';
import {
    acceptsFiles,
    reportChannels,
    reportFormats,
    type ReportCadence,
    type ReportChannel,
    type ReportFormat,
    type AutomationView,
    type DeliveryPreview,
    type ScheduleView,
} from '@dory/shared/types/report-automation';
import type { WorkDocumentContent, ReportLayout } from '@dory/shared/types/work-document';
import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogDescription, DialogTitle, DialogContent, DialogTrigger, DialogHeader } from '@/registry/new-york-v4/ui/dialog';
import { SelectItem } from '@/registry/new-york-v4/ui/select';
import { workRequest } from '@/lib/work-documents/client';
import { ReportBackground } from './report-background';
import { ReportLayoutView } from './report-layout-view';
import { ReportSelect } from './report-select';

type Props = {
    showLabel?: boolean;
    schedules?: AutomationView;
    external?: boolean;
    canDownload?: boolean;
    protectedLink?: boolean;
    documentId?: string;
    revision?: number;
    shareId?: string;
    layout?: ReportLayout;
    disabled?: boolean;
};
const api = '/api/report-automation';
const unread = (job: ScheduleView) => (job.reason !== 'access' && job.channel === 'inbox' ? job.runs.filter(run => run.state === 'accepted' && !run.readAt).length : 0);
export const needsAttention = (job: ScheduleView) => Boolean(job.reason && !['unchanged', 'superseded', 'cancelled'].includes(job.reason));
type Result = { preview?: DeliveryPreview; content?: WorkDocumentContent; capturedAt?: string; ok?: boolean };
export function DeliveryPreviewContent({ data }: { data: DeliveryPreview }) {
    const t = useTranslations('ReportAutomation');
    return (
        <section className="space-y-2 rounded-md border p-3">
            <p className="text-sm leading-6 whitespace-pre-wrap wrap-anywhere">{data.text}</p>
            {data.warning && <p className="text-muted-foreground">{t(data.warning === 'summary' ? 'omitted' : data.warning)}</p>}
            {data.files.map(file => (
                <a key={file.filename} download={file.filename} href={'data:' + file.contentType + ';base64,' + file.base64} className="mr-3 underline">
                    {file.filename}
                </a>
            ))}
            <a target="_blank" rel="noopener noreferrer" className="underline" href={data.path}>
                {t('open')}
            </a>
        </section>
    );
}
export function ReportSubscribeButton(props: Props & { shareId: string; documentId: string }) {
    return <ReportAutomationButton {...props} />;
}

export function ReportAutomationButton(props: Props) {
    const t = useTranslations('ReportAutomation');
    const headingRef = useRef<HTMLHeadingElement>(null);
    const [open, setOpen] = useState(false);
    const org = useOrganizationId();
    const label = t(props.shareId ? 'subscribe' : 'title');
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={
                    <Button
                        type="button"
                        title={label}
                        aria-label={label}
                        size={props.documentId && !props.shareId && !props.showLabel ? 'icon-sm' : 'sm'}
                        disabled={props.disabled}
                        variant="outline"
                    />
                }
            >
                {props.shareId ? <Bell /> : <CalendarClock />}
                {(!props.documentId || props.shareId || props.showLabel) && label}
            </DialogTrigger>
            <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl" initialFocus={headingRef}>
                <DialogHeader className="shrink-0 gap-2 border-b px-4 py-4 pe-12 text-start sm:px-6 sm:pe-12">
                    <DialogTitle ref={headingRef} tabIndex={-1} className="flex items-center gap-2 outline-none">
                        <CalendarClock className="size-4 text-muted-foreground" />
                        {label}
                    </DialogTitle>
                    <DialogDescription className="text-xs leading-5">{t(isDesktopRuntime() ? 'desktop' : 'server')}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 min-w-0 overflow-y-auto px-4 py-4 sm:px-6">
                    {open && (props.schedules ? <ScheduleList {...props} data={props.schedules} /> : <ScheduleDialogContent {...props} key={org} />)}
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function useReportSchedules(active: boolean, documentId?: string, revision?: number) {
    const org = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    const params = documentId && revision ? '?documentId=' + encodeURIComponent(documentId) + '&revision=' + revision : '';
    return useQuery({
        queryKey: ['report-automation', org, access.data?.userId, params],
        queryFn: ({ signal }) => workRequest<AutomationView>(api + params, undefined, signal),
        enabled: !access.isError && !!access.data?.userId && !!access.data.permissions.report?.read,
        refetchInterval: q => (!active ? 60000 : q.state.data?.jobs.some(j => j.busy) ? 3000 : 30000),
        retry: false,
        gcTime: 0,
    });
}

function ScheduleDialogContent(props: Props) {
    const t = useTranslations('ReportAutomation');
    const query = useReportSchedules(true, props.documentId, props.revision);
    if (!query.data || query.isError) return <p role="status">{query.isError ? t('error') : t('loading')}</p>;
    return <ScheduleList {...props} data={query.data} />;
}

type ScheduleListProps = Props & {
    data: AutomationView;
    attention?: boolean;
    onAttentionChange?: (value: boolean) => void;
};

export function ScheduleList({ data, attention, onAttentionChange, documentId, revision, shareId, layout, external, canDownload, protectedLink }: ScheduleListProps) {
    const refresh = useWorkReportStage('P3');
    const delivery = useWorkReportStage('P4');
    const enabled = (job: ScheduleView) => (job.channel ? delivery : refresh);
    const t = useTranslations('ReportAutomation');
    const org = useOrganizationId();
    const client = useQueryClient();
    const [filter, setFilter] = useState<'schedules' | 'inbox' | 'alerts'>('schedules');
    const locale = useLocale();
    const date = (value: string | null, zone?: string) => (value ? new Date(value).toLocaleString(locale, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }) : '—');
    const ui = useTranslations('ReportData');
    const [serviceId, setService] = useState('');
    const [bindings, setBindings] = useState<Record<string, string>>({});
    const [name, setName] = useState('');
    const [channel, setChannel] = useState<ReportChannel>('inbox');
    const [formats, setFormats] = useState<ReportFormat[]>(['link']);
    const [card, setCard] = useState(false);
    const [target, setTarget] = useState('');
    const [template, setTemplate] = useState('');
    const [approved, setApproved] = useState(false);
    const [rebinding, setRebinding] = useState<ScheduleView>();
    const formRef = useRef<HTMLFormElement>(null);
    const [cadence, setCadence] = useState<ReportCadence>({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, frequency: 'daily', hour: 9, minute: 0, weekday: 1 });
    const [preview, setPreview] = useState<{ key: string; data: DeliveryPreview }>();
    const [result, setResult] = useState<Result & { jobId?: unknown }>();
    const draft = {
        documentId: documentId ?? rebinding?.documentId,
        revision: revision ?? rebinding?.revision,
        shareId,
        name,
        cadence,
        serviceId: serviceId || undefined,
        bindings: data?.sources.flatMap(s => (bindings[s.connectionId] === undefined ? [] : [{ connectionId: s.connectionId, identityId: bindings[s.connectionId] }])),
        channel,
        formats,
        target,
        template,
        card,
        groupApproved: approved,
    };
    const key = JSON.stringify(draft);
    const mutation = useMutation({
        mutationFn: (body: Record<string, unknown>) => workRequest<Result>(api, body),
        onMutate: () => setResult(undefined),
        onSuccess: (response, body) => {
            if (body.action === 'preview' && response.preview)
                setPreview({ key: JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'action'))), data: response.preview });
            else if (response.content || response.preview) setResult({ ...response, jobId: body.id });
            else {
                toast.success(t('saved'));
                setPreview(undefined);
                setRebinding(undefined);
                if (['create', 'rebind'].includes(String(body.action))) {
                    setTarget('');
                    setName('');
                    setApproved(false);
                }
            }
            void client.invalidateQueries({ queryKey: ['report-automation', org] });
        },
        onError: error => toast.error(error.message),
        gcTime: 0,
    });
    const send = mutation.mutate;
    const scoped = data.jobs.filter(job => (!documentId || job.documentId === documentId) && (!shareId || shareId === job.shareId));
    const alerts = scoped.filter(needsAttention);
    const inbox = scoped.filter(unread);
    const counts = { alerts: alerts.length, inbox: inbox.reduce((count, j) => count + unread(j), 0), schedules: scoped.length };
    const current = onAttentionChange ? (attention ? 'alerts' : 'schedules') : counts[filter] ? filter : 'schedules';
    const jobs = current === 'alerts' ? alerts : current === 'inbox' ? inbox : scoped;
    const canDisplay = result && scoped.some(j => j.id === result.jobId && j.reason !== 'access');
    const accounts = data.accounts.filter(a => !documentId || a.documentId === documentId);
    const disabled = mutation.isPending;
    const update = (job: ScheduleView, action: string, runId?: string) => send({ action, id: job.id, expected: job.updatedAt, runId });
    const grants = accounts.filter(a => a.documentId === draft.documentId && a.revision === draft.revision);
    const bindingValid = serviceId
        ? grants.some(grant => grant.id === serviceId)
        : !!documentId && !data.unavailable && !!data.sources.length && data.sources.every(s => s.identities.some(i => i.id === bindings[s.connectionId]));
    const number = (field: 'hour' | 'minute' | 'weekday', max: number) => (
        <label className="space-y-1">
            {t(field)}
            <Input type="number" min={0} max={max} required value={cadence[field]} onChange={e => setCadence({ ...cadence, [field]: Number(e.target.value) })} />
        </label>
    );
    return (
        <div className="space-y-5 text-sm">
            {!shareId && isDesktopRuntime() && <ReportBackground schedules={data} />}
            {!data.enabled && (shareId || !isDesktopRuntime()) && <p role="alert">{t('off')}</p>}
            {documentId && !shareId && data.unavailable && !accounts.length && <p className="text-muted-foreground rounded-md border p-4">{t('unsupported')}</p>}
            {(shareId ? delivery : refresh) && draft.documentId && (shareId || !data.unavailable || !!grants.length || !!rebinding) && (
                <form
                    ref={formRef}
                    className="min-w-0 space-y-4 rounded-lg border bg-muted/15 p-3 sm:p-4 [&_input]:min-w-0 [&_button]:max-w-full"
                    onSubmit={e => {
                        e.preventDefault();
                        if (!shareId && !bindingValid) return;
                        send(rebinding ? { ...draft, action: 'rebind', id: rebinding.id, expected: rebinding.updatedAt } : { ...draft, action: 'create' });
                    }}
                >
                    <div className="flex items-center justify-between">
                        <h3 className="font-medium">
                            {t(rebinding ? 'rebind' : shareId ? 'subscribe' : 'refresh')}
                            {rebinding && <span className="wrap-anywhere"> · {rebinding.name}</span>}
                            {draft.revision ? ' · v' + draft.revision : ''}
                        </h3>
                        {rebinding && (
                            <Button type="button" variant="ghost" size="sm" onClick={() => setRebinding(undefined)}>
                                {t('back')}
                            </Button>
                        )}
                    </div>
                    {!rebinding && (
                        <label className="block space-y-1">
                            {t('name')}
                            <Input required maxLength={90} value={name} onChange={e => setName(e.target.value)} />
                        </label>
                    )}
                    {shareId ? (
                        <>
                            <div className="flex flex-wrap gap-2">
                                <ReportSelect
                                    aria-label={t('channel')}
                                    value={channel}
                                    onValueChange={s => {
                                        setChannel(s as ReportChannel);
                                        setCard(false);
                                        setTarget('');
                                        setFormats(['link']);
                                        setApproved(false);
                                    }}
                                >
                                    {reportChannels
                                        .filter(c => c === 'inbox' || (!isDesktopRuntime() && (external || c === 'email')))
                                        .map(c => (
                                            <SelectItem key={c} value={c}>
                                                {t(c)}
                                            </SelectItem>
                                        ))}
                                </ReportSelect>
                                {channel !== 'inbox' && (
                                    <Input
                                        className="min-w-52 flex-1"
                                        type={channel === 'email' ? 'email' : 'password'}
                                        autoComplete="off"
                                        value={target}
                                        required
                                        placeholder={channel === 'email' ? t('recipient') : 'https://…'}
                                        onChange={e => {
                                            setApproved(false);
                                            setTarget(e.target.value);
                                        }}
                                    />
                                )}
                            </div>
                            <Input maxLength={200} value={template} placeholder={t('template')} onChange={e => setTemplate(e.target.value)} />
                            <div className="flex flex-wrap gap-4">
                                {reportFormats.map(f => (
                                    <label key={f} className="flex items-center gap-1.5">
                                        <Checkbox
                                            disabled={f === 'link' || protectedLink || (['image', 'pdf'].includes(f) && (!acceptsFiles(channel) || !canDownload))}
                                            checked={formats.includes(f)}
                                            onCheckedChange={on => {
                                                setFormats(on ? [...formats, f] : formats.filter(v => v !== f));
                                                setApproved(false);
                                            }}
                                        />
                                        {t(f)}
                                    </label>
                                ))}
                            </div>
                            {['feishu', 'wecom'].includes(channel) && (
                                <label className="flex items-center gap-2">
                                    <Checkbox checked={card} onCheckedChange={value => setCard(value === true)} />
                                    {t('card')}
                                </label>
                            )}
                            {protectedLink && <p className="text-muted-foreground">{t('locked')}</p>}
                            {!acceptsFiles(channel) && <p className="text-muted-foreground">{t('textOnly')}</p>}
                            {channel !== 'inbox' && (
                                <label className="flex items-center gap-2">
                                    <Checkbox checked={approved} onCheckedChange={v => setApproved(v === true)} />
                                    {t('approve')}
                                </label>
                            )}
                            {preview?.key === key && <DeliveryPreviewContent data={preview.data} />}
                        </>
                    ) : (
                        <>
                            <ReportSelect value={serviceId} aria-label={t('identity')} onValueChange={setService}>
                                {documentId && <SelectItem value="__none">{t('personal')}</SelectItem>}
                                {grants.map(a => (
                                    <SelectItem key={a.id} value={a.id}>
                                        {t('service')} · {a.name}
                                    </SelectItem>
                                ))}
                            </ReportSelect>
                            {!serviceId &&
                                data.sources.map(s => (
                                    <div key={s.connectionId} className="flex items-center gap-3">
                                        <span>{s.name}</span>
                                        <ReportSelect
                                            aria-label={s.name}
                                            value={bindings[s.connectionId] === undefined ? '' : 'id:' + bindings[s.connectionId]}
                                            onValueChange={id => setBindings({ ...bindings, [s.connectionId]: id.slice(3) })}
                                        >
                                            {s.identities.map(i => (
                                                <SelectItem key={i.id} value={'id:' + i.id}>
                                                    {i.name || t('local')}
                                                </SelectItem>
                                            ))}
                                        </ReportSelect>
                                    </div>
                                ))}
                            {data.unavailable && <p className="text-muted-foreground">{t('unsupported')}</p>}
                            {data.admin && !serviceId && !rebinding && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={disabled || !bindingValid || !name.trim()}
                                    onClick={() => {
                                        if (window.confirm(t('scope'))) send({ ...draft, action: 'authorize' });
                                    }}
                                >
                                    {t('authorize')}
                                </Button>
                            )}
                        </>
                    )}
                    <div className="flex flex-wrap items-end gap-2">
                        <ReportSelect
                            aria-label={t('frequency')}
                            value={cadence.frequency}
                            onValueChange={s => setCadence({ ...cadence, frequency: s as ReportCadence['frequency'] })}
                        >
                            {(['hourly', 'daily', 'weekly'] as const).map(f => (
                                <SelectItem key={f} value={f}>
                                    {t(f)}
                                </SelectItem>
                            ))}
                        </ReportSelect>
                        <label className="min-w-36 flex-1 space-y-1">
                            {t('zone')}
                            <Input required value={cadence.zone} onChange={e => setCadence({ ...cadence, zone: e.target.value })} />
                        </label>
                        {cadence.frequency === 'weekly' && number('weekday', 6)}
                        {cadence.frequency !== 'hourly' && number('hour', 23)}
                        {number('minute', 59)}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {shareId && (
                            <Button variant="outline" type="button" disabled={disabled} onClick={() => send({ ...draft, action: 'preview' })}>
                                {t('preview')}
                            </Button>
                        )}
                        <Button type="submit" disabled={disabled || !data.enabled || (shareId ? preview?.key !== key : !bindingValid)}>
                            {t(rebinding ? 'savePaused' : 'create')}
                        </Button>
                    </div>
                </form>
            )}
            {accounts.map(a => (
                <div className="flex items-center justify-between" key={a.id}>
                    {t('service')} · {a.name} · v{a.revision}
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => {
                            if (window.confirm(t('confirm'))) send({ action: 'disable', id: a.id });
                        }}
                    >
                        {t('disable')}
                    </Button>
                </div>
            ))}
            {canDisplay && result?.preview && <DeliveryPreviewContent data={result.preview} />}
            {canDisplay && result?.content && (
                <>
                    <p>
                        {date(result.capturedAt ?? null)} · {t('review')}
                    </p>
                    <ReportLayoutView content={result.content} layout={layout ?? result.content.layouts?.defaultLayout ?? 'document'} onGroup={() => {}} />
                </>
            )}
            {onAttentionChange
                ? (counts.alerts > 0 || attention) && (
                      <Button size="sm" variant={attention ? 'secondary' : 'outline'} aria-pressed={attention} onClick={() => onAttentionChange(!attention)}>
                          <TriangleAlert className="text-destructive" />
                          {ui('alerts')} ({counts.alerts})
                      </Button>
                  )
                : (!!counts.alerts || !!counts.inbox) && (
                      <nav className="flex flex-wrap gap-1 border-b pb-2">
                          {(['schedules', 'inbox', 'alerts'] as const).map(
                              key =>
                                  counts[key] > 0 && (
                                      <Button
                                          key={key}
                                          size="sm"
                                          className="text-xs"
                                          variant={current === key ? 'secondary' : 'ghost'}
                                          aria-pressed={current === key}
                                          onClick={() => setFilter(key)}
                                      >
                                          {ui(key)}
                                          <Badge variant={key === 'alerts' ? 'destructive' : 'outline'}>{counts[key]}</Badge>
                                      </Button>
                                  ),
                          )}
                      </nav>
                  )}
            {!jobs.length && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground">{attention ? ui('noAlerts') : t('empty')}</p>}
            <div className="divide-y">
                {jobs.map(job => (
                    <section key={job.id} className="min-w-0 space-y-3 py-5 first:pt-0 last:pb-0" data-testid="report-schedule">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1.5">
                                <h3 className="text-base font-semibold leading-snug wrap-anywhere">{job.name}</h3>
                                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                    <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
                                        {job.channel ? (
                                            <Bell className="size-3.5 shrink-0" />
                                        ) : job.serviceId ? (
                                            <Building2 className="size-3.5 shrink-0" />
                                        ) : (
                                            <UserRound className="size-3.5 shrink-0" />
                                        )}
                                        {job.channel ? t(job.channel) : job.serviceId ? t('service') : t('personal')}
                                        {job.target ? ' · ' + job.target : job.serviceId && job.actor !== job.serviceId ? ' · ' + job.actor : ''}
                                    </span>
                                    <span className="inline-flex items-center gap-1.5">
                                        <CalendarClock className="size-3.5" />
                                        {t(job.cadence.frequency)} · {job.cadence.zone}
                                    </span>
                                </div>
                            </div>
                            <Badge variant="secondary" className={job.state === 'active' || job.busy ? 'bg-primary/10 text-primary' : undefined}>
                                {job.busy ? <LoaderCircle className="animate-spin" /> : job.state === 'active' ? <CircleCheck /> : <Pause />}
                                {t(job.busy ? 'running' : job.state)}
                            </Badge>
                        </div>
                        <dl className="grid gap-3 rounded-md bg-muted/50 px-3 py-2.5 sm:grid-cols-2">
                            <div>
                                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                    <History className="size-3.5" />
                                    {t('last')}
                                </dt>
                                <dd className="mt-1 text-sm font-medium tabular-nums">{job.lastSuccess ? date(job.lastSuccess, job.cadence.zone) : ui('never')}</dd>
                            </div>
                            <div className="sm:border-s sm:ps-4">
                                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                    <Clock3 className="size-3.5" />
                                    {t('next')}
                                </dt>
                                <dd className="mt-1 text-sm font-medium tabular-nums">{job.state === 'active' ? date(job.nextAt, job.cadence.zone) : ui('paused')}</dd>
                            </div>
                        </dl>
                        {job.reason && (
                            <p role="status" className="flex items-start gap-2 text-xs leading-5">
                                {needsAttention(job) && <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />}
                                {t(job.reason === 'summary' ? 'omitted' : job.reason)}
                            </p>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5 [&_button]:text-xs">
                            {job.state === 'active' && (
                                <Button size="sm" disabled={disabled || job.busy || !data.enabled || !enabled(job)} onClick={() => update(job, 'run')}>
                                    <Play />
                                    {t('run')}
                                </Button>
                            )}
                            {!shareId && (documentId || !job.serviceId) && !job.shareId && job.lastSuccess && (
                                <Button size="sm" variant="outline" disabled={disabled} onClick={() => update(job, 'batch')}>
                                    <RefreshCw />
                                    {t('latest')}
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={disabled || ((!enabled(job) || !data.enabled) && job.state !== 'active')}
                                onClick={() => update(job, job.state === 'active' ? 'pause' : 'resume')}
                            >
                                {job.state === 'active' ? <Pause /> : <Play />}
                                {t(job.state === 'active' ? 'pause' : 'resume')}
                            </Button>
                            {(documentId
                                ? job.shareId === shareId
                                : data.admin && !!job.serviceId && accounts.some(a => a.documentId === job.documentId && a.revision === job.revision)) && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={disabled || job.busy || !enabled(job)}
                                    onClick={() => {
                                        setRebinding(job);
                                        setCadence(job.cadence);
                                        setService('');
                                        setName(job.name);
                                        setTarget('');
                                        setFormats(job.formats ?? ['link']);
                                        setChannel(job.channel ?? 'inbox');
                                        setTemplate(job.template ?? '');
                                        setCard(!!job.card);
                                        setApproved(false);
                                        setPreview(undefined);
                                        requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: 'start' }));
                                    }}
                                >
                                    <SlidersHorizontal />
                                    {t('rebind')}
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant="ghost"
                                className="ms-auto text-muted-foreground hover:text-destructive"
                                disabled={disabled}
                                onClick={() => {
                                    if (window.confirm(t('confirm'))) update(job, 'cancel');
                                }}
                            >
                                <Trash2 />
                                {t(job.channel ? 'unsubscribe' : 'cancel')}
                            </Button>
                        </div>
                        <details
                            className="group/history border-t pt-2"
                            open={job.runs.some(r => r.state === 'unknown' || (documentId && job.channel === 'inbox' && r.state === 'accepted' && !r.readAt))}
                        >
                            <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                                <ChevronDown className="size-3.5 -rotate-90 group-open/history:rotate-0" />
                                {t(documentId && job.channel === 'inbox' ? 'inbox' : 'history')} ({job.runs.length})
                            </summary>
                            {job.runs.map(r => (
                                <div key={r.id} className="flex flex-wrap items-center gap-2 py-1 text-xs tabular-nums">
                                    {date(r.scheduledAt, job.cadence.zone)}
                                    <Badge variant="outline">{t(r.state)}</Badge> {r.reason && t(r.reason === 'summary' ? 'omitted' : r.reason)}
                                    {r.state === 'unknown' && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={disabled}
                                            onClick={() => {
                                                if (window.confirm(t('confirm'))) update(job, 'ack', r.id);
                                            }}
                                        >
                                            {t('ack')}
                                        </Button>
                                    )}
                                    {documentId && job.channel === 'inbox' && job.reason !== 'access' && r.state === 'accepted' && (
                                        <Button disabled={disabled} size="sm" variant="link" onClick={() => update(job, 'read', r.id)}>
                                            {t(r.readAt ? 'open' : 'unread')}
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </details>
                    </section>
                ))}
            </div>
        </div>
    );
}
