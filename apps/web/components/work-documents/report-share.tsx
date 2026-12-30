'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, Eye, FileText, Link2, LoaderCircle, Printer, Share2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { newTokenId } from '@dory/shared/id';
import type { WorkDocumentView, ReportLayout } from '@dory/shared/types/work-document';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { WorkRequestError } from '@/lib/work-documents/client';
import { snapshotItems } from '@/lib/work-documents/report-snapshot';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useSnapshotSelection } from './report-snapshot-context';
import { ShareConnection, useShareConnection } from './share-connection';
import { LinkResult, ShareError, ShareLinks, shareRequest } from './report-share-links';
import { useWorkReportStage } from './work-report-rollout';

type Props = { document: WorkDocumentView; layout: ReportLayout };
type Rights = { internal: boolean; public: boolean; ask: boolean; download: boolean };
type Permission = 'view' | 'download' | 'ask' | 'both';
type Mode = 'share' | 'manage' | 'preview';
type Preview = { html: string; digest: string; tables: { index: number; rows: number; columns: number }[] };

function useSettledInput(value: string) {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setSettled(value), 300);
        return () => clearTimeout(timer);
    }, [value]);
    return settled === value;
}

export function ReportShareButton({ compact, ...props }: Props & { compact: boolean }) {
    const t = useTranslations('ReportShare');
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={<Button type="button" size="sm" className="h-7 shrink-0 gap-1.5 px-2 text-xs" data-testid="report-share" aria-label={t('share')} title={t('share')} />}
            >
                <Share2 className="size-3.5" />
                {!compact && t('share')}
            </DialogTrigger>
            {open && <ShareDialog key={[props.document.id, props.document.revision, props.layout].join(':')} {...props} />}
        </Dialog>
    );
}

function ShareDialog({ document: report, layout }: Props) {
    const t = useTranslations('ReportShare');
    const p = useTranslations('ReportPublish');
    const grant = useTranslations('ReportGrant');
    const locale = normalizeLocale(useLocale());
    const client = useQueryClient();
    const access = useCurrentOrganizationAccess().data;
    const permissions = access?.permissions;
    const enabled = useWorkReportStage('P4');
    const desktop = isDesktopRuntime();
    const connection = useShareConnection();
    const targetId = desktop ? connection.data?.target?.id : undefined;
    const { selection, content, revision } = useSnapshotSelection(report.content, report.revision);
    const [mode, setMode] = useState<Mode>('share');
    const [title, setTitle] = useState(report.title);
    const [audience, setAudience] = useState<'member' | 'link'>();
    const [email, setEmail] = useState('');
    const [formTarget, setFormTarget] = useState(targetId);
    const [password, setPassword] = useState('');
    const [choice, setChoice] = useState<Permission>('view');
    const [days, setDays] = useState('7');
    const [excluded, setExcluded] = useState<string[]>([]);
    // Keep the local preview and selection across authorization, but never
    // validate an address or submit a password against a different service.
    if (formTarget !== targetId) {
        setFormTarget(targetId);
        setAudience(undefined);
        setEmail('');
        setPassword('');
        setChoice('view');
    }
    const original = '/api/work-documents/' + encodeURIComponent(report.id) + '/shares';
    const endpoint = original + '?snapshots=1';
    const scope = [access?.organizationId, access?.userId, report.id, targetId];
    const items = useMemo(() => snapshotItems(content, layout, selection, locale), [content, layout, selection, locale]);
    const included = items.filter(item => !excluded.includes(item.id));
    const blocked = included.some(item => item.blocked);
    const valid = revision === report.revision && !!title.trim() && !!included.length && !blocked && included.length <= 50;
    const settledTitle = useSettledInput(title.trim());
    const source = { layout, locale, revision, title: title.trim(), selection: { ...selection, itemIds: included.map(item => item.id) } };
    const preview = useQuery({
        queryKey: ['snapshot-preview', ...scope, source],
        gcTime: 0,
        retry: false,
        networkMode: 'always',
        meta: { silentError: true },
        enabled: settledTitle && valid && mode !== 'manage',
        staleTime: Infinity,
        queryFn: ({ signal }) => shareRequest<Preview>(original + '/preview', 'POST', source, signal),
    });
    const available = enabled && !!permissions?.report.write && (!desktop || !!targetId);
    const capabilities = useQuery({
        queryKey: ['snapshot-capabilities', ...scope],
        enabled: available,
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
        queryFn: ({ signal }) => shareRequest<Rights>(endpoint, 'PATCH', { targetId }, signal),
    });
    const rights = available && !capabilities.isError ? capabilities.data : undefined;
    const kind = audience ?? (rights && !rights.internal && rights.public ? 'link' : 'member');
    const member = kind === 'member';
    const address = email.trim();
    const settledEmail = useSettledInput(address);
    const recipient = useQuery({
        queryKey: ['snapshot-recipient', ...scope, address],
        retry: false,
        gcTime: 0,
        meta: { silentError: true },
        enabled: formTarget === targetId && settledEmail && !!rights?.internal && member && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address),
        queryFn: ({ signal }) => shareRequest<Rights>(endpoint, 'PATCH', { targetId, email: address }, signal),
    });
    const allowed = member ? (rights?.internal && settledEmail && !recipient.isError ? recipient.data : undefined) : rights?.public ? rights : undefined;
    const ask = choice === 'ask' || choice === 'both';
    const download = choice === 'download' || choice === 'both';
    const submit =
        formTarget === targetId &&
        valid &&
        settledTitle &&
        preview.isSuccess &&
        !!allowed &&
        (!ask || (member && allowed.ask)) &&
        (!download || allowed.download) &&
        (member || !password || password.trim().length >= 8);
    const operation = useRef<{ body: string; id: string } | null>(null);
    const create = useMutation({
        gcTime: 0,
        retry: false,
        networkMode: 'always',
        meta: { silentError: true },
        mutationFn: async () => {
            if (!submit || !preview.data) throw new Error();
            const actions = [...(ask ? ['ask'] : []), ...(download ? ['download'] : [])];
            const options = member ? { kind, email: address, actions } : { kind, password: password || undefined, actions };
            const body = { ...source, targetId, options, days: Number(days), digest: preview.data.digest };
            const fingerprint = JSON.stringify(body);
            if (operation.current?.body !== fingerprint) operation.current = { body: fingerprint, id: newTokenId() };
            return shareRequest<{ path: string }>(endpoint, 'POST', { ...body, operationId: operation.current.id });
        },
        onSuccess: () => {
            operation.current = null;
            setPassword('');
        },
        onError: error => {
            if (error instanceof WorkRequestError && [400, 403, 410, 413, 415, 422].includes(error.status)) operation.current = null;
        },
        onSettled: () => client.invalidateQueries({ queryKey: ['report-snapshots'] }),
    });
    const manage = () => {
        create.reset();
        setMode('manage');
    };
    return (
        <DialogContent className={'max-h-[92dvh] min-w-0 overflow-y-auto ' + (mode === 'preview' ? 'sm:max-w-5xl' : 'sm:max-w-lg')}>
            <DialogHeader className="min-w-0 pr-6 text-left">
                <DialogTitle className="flex items-center gap-2">
                    {mode !== 'share' && (
                        <Button aria-label={t('back')} size="icon" className="size-7" variant="ghost" onClick={() => setMode('share')}>
                            <ArrowLeft />
                        </Button>
                    )}
                    {t(mode)}
                </DialogTitle>
                <DialogDescription className="truncate">
                    {report.title} · {t('version', { version: report.version ?? revision })}
                    {!desktop && <span className="block truncate">{grant('service', { origin: window.location.origin })}</span>}
                </DialogDescription>
            </DialogHeader>
            {desktop && (
                <div hidden={mode === 'preview'}>
                    <ShareConnection />
                </div>
            )}
            {mode === 'manage' ? (
                <ShareLinks endpoint={endpoint} />
            ) : mode === 'preview' ? (
                <>
                    {preview.data && <iframe title={p('preview')} className="h-[64dvh] w-full rounded-lg border bg-background" srcDoc={preview.data.html} sandbox="" />}
                    <div className="flex flex-wrap items-center gap-3">
                        {preview.data?.tables.map(table => (
                            <span key={table.index} className="text-xs text-muted-foreground">
                                {t('table')} · {t('size', table)}
                            </span>
                        ))}
                        {permissions?.exports.run && preview.data && (
                            <Button type="button" variant="outline" className="ml-auto" onClick={() => printSnapshot(preview.data.html, report.title)}>
                                <Printer />
                                {t('pdf')}
                            </Button>
                        )}
                    </div>
                </>
            ) : create.data ? (
                <div className="grid min-w-0 gap-4">
                    <LinkResult path={create.data.path} />
                    <p className="text-sm text-muted-foreground">{t('revokeHint')}</p>
                    <div className="flex flex-wrap justify-between gap-2">
                        <Button variant="ghost" onClick={manage}>
                            {t('manage')}
                        </Button>
                        <Button variant="outline" onClick={() => create.reset()}>
                            {p('another')}
                        </Button>
                    </div>
                </div>
            ) : (
                <form
                    className="grid min-w-0 gap-4 text-sm"
                    onSubmit={event => {
                        event.preventDefault();
                        if (submit && !create.isPending) create.mutate();
                    }}
                >
                    <fieldset className="grid min-w-0 gap-4" disabled={create.isPending}>
                        <div className="flex items-center gap-2">
                            <Input value={title} onChange={e => setTitle(e.target.value)} required maxLength={160} aria-label={p('title')} className="min-w-0" />
                            <Button
                                type="button"
                                data-testid="report-share-preview"
                                size="sm"
                                variant="outline"
                                disabled={!valid || !settledTitle || !preview.isSuccess}
                                onClick={() => setMode('preview')}
                            >
                                {valid && preview.isFetching ? <LoaderCircle className="animate-spin" /> : <Eye />}
                                {t('preview')}
                            </Button>
                        </div>
                        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                            <label className="grid min-w-0 gap-1.5">
                                {p('audience')}
                                <Select
                                    value={kind}
                                    disabled={!rights}
                                    onValueChange={value => {
                                        setAudience(value === 'member' ? 'member' : 'link');
                                        setChoice('view');
                                        setPassword('');
                                        setEmail('');
                                    }}
                                >
                                    <SelectTrigger className="w-full" aria-label={p('audience')}>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="member" disabled={!rights?.internal}>
                                            {t('member')}
                                        </SelectItem>
                                        <SelectItem value="link" disabled={!rights?.public}>
                                            {p('link')}
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            </label>
                            <label className="grid min-w-0 gap-1.5">
                                {t('permissions')}
                                <Select
                                    value={choice}
                                    disabled={!allowed}
                                    onValueChange={value => {
                                        if (value === 'view' || value === 'download' || value === 'ask' || value === 'both') setChoice(value);
                                    }}
                                >
                                    <SelectTrigger className="w-full" aria-label={t('permissions')}>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="view">{t('view')}</SelectItem>
                                        <SelectItem value="download" disabled={!allowed?.download}>
                                            {t('download')}
                                        </SelectItem>
                                        {member && (
                                            <SelectItem value="ask" disabled={!allowed?.ask}>
                                                {t('ask')}
                                            </SelectItem>
                                        )}
                                        {member && (
                                            <SelectItem value="both" disabled={!allowed?.ask || !allowed.download}>
                                                {t('both')}
                                            </SelectItem>
                                        )}
                                    </SelectContent>
                                </Select>
                            </label>
                        </div>
                        <div className="grid gap-1.5">
                            {member ? (
                                <Input
                                    type="email"
                                    disabled={!rights?.internal}
                                    autoComplete="off"
                                    value={email}
                                    required
                                    maxLength={254}
                                    aria-label={p('email')}
                                    placeholder={p('email')}
                                    onChange={e => {
                                        setEmail(e.target.value);
                                        setChoice('view');
                                    }}
                                />
                            ) : (
                                <Input
                                    type="password"
                                    autoComplete="new-password"
                                    minLength={8}
                                    maxLength={128}
                                    aria-label={p('password')}
                                    placeholder={p('optionalPassword')}
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                />
                            )}
                            <p className="text-xs leading-relaxed text-muted-foreground">{member ? p('memberHint') : t('forward')}</p>
                            {member && recipient.isFetching && <LoaderCircle className="size-4 animate-spin text-muted-foreground" />}
                            {member && recipient.isError && (
                                <p className="text-xs text-destructive" role="alert">
                                    {t('recipient')}
                                </p>
                            )}
                        </div>
                        <details className="min-w-0 rounded-lg border" data-testid="report-share-content">
                            <summary className="flex cursor-pointer list-none items-center gap-2 p-3">
                                <FileText className="size-4" />
                                {t('content')}
                                <span className="ml-auto text-xs text-muted-foreground">{excluded.length ? t('selected', { count: included.length }) : t('all')}</span>
                                <ChevronDown className="size-4" />
                            </summary>
                            <div className="max-h-44 overflow-y-auto border-t p-2">
                                {items.map(item => (
                                    <label key={item.id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-xs hover:bg-muted">
                                        <Checkbox
                                            checked={!excluded.includes(item.id)}
                                            onCheckedChange={v => setExcluded(current => (v === true ? current.filter(id => id !== item.id) : [...current, item.id]))}
                                        />
                                        <span className="min-w-0 flex-1 truncate" title={item.title}>
                                            {item.title || t(item.kind === 'table' ? 'table' : 'content')}
                                        </span>
                                        {item.blocked ? (
                                            <span className="text-destructive">{t(item.tooLarge ? 'large' : 'blocked')}</span>
                                        ) : (
                                            item.rows !== undefined && <span className="text-muted-foreground">{t('size', { rows: item.rows, columns: item.columns ?? 0 })}</span>
                                        )}
                                    </label>
                                ))}
                            </div>
                        </details>
                        <p className="-mt-2 text-xs leading-relaxed text-muted-foreground">{t('check')}</p>
                        <div className="flex items-center justify-between gap-2">
                            {p('validity')}
                            <Select value={days} onValueChange={value => value !== null && setDays(value)}>
                                <SelectTrigger aria-label={p('validity')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {['1', '7', '30'].map(value => (
                                        <SelectItem key={value} value={value}>
                                            {p('days', { count: Number(value) })}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </fieldset>
                    {!enabled || !permissions?.report.write || (rights && !rights.internal && !rights.public) ? (
                        <p className="text-muted-foreground">{t('denied')}</p>
                    ) : capabilities.error ? (
                        <ShareError error={capabilities.error} />
                    ) : null}
                    {revision !== report.revision || blocked || !included.length || included.length > 50 ? (
                        <p role="alert" className="text-destructive">
                            {t(revision !== report.revision ? 'changed' : included.length > 50 || included.some(item => item.tooLarge) ? 'large' : 'incomplete')}
                        </p>
                    ) : preview.error ? (
                        <ShareError error={preview.error} />
                    ) : null}
                    {create.error && <ShareError error={create.error} />}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                        <Button variant="ghost" type="button" className="px-2" disabled={create.isPending} onClick={manage}>
                            {t('manage')}
                        </Button>
                        <Button type="submit" data-testid="report-share-create" disabled={!submit || create.isPending}>
                            {create.isPending ? <LoaderCircle className="animate-spin" /> : <Link2 />}
                            {t('create')}
                        </Button>
                    </div>
                </form>
            )}
        </DialogContent>
    );
}

function printSnapshot(html: string, title: string) {
    const frame = document.createElement('iframe');
    frame.title = title;
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
    frame.sandbox.add('allow-modals', 'allow-same-origin');
    frame.onload = () => {
        frame.contentWindow?.print();
        setTimeout(() => frame.remove(), 60000);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
}
