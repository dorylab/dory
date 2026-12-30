'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { ReportLayout, WorkDocumentView } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Share2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { authFetch } from '@/lib/client/auth-fetch';
import { publishableItems, projectPublication, type ReaderSelection, type ReportShareKind, type ReportShareSummary } from '@/lib/work-documents/report-publication';
import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { ReportSubscribeButton } from './report-automation';
import { EmbedCode } from './shared-code';
import { ReaderControlFields } from './reader-controls';
import { MemberRightsPreview, GrantRights, initialSettings, ManageShare, ScopeFields, shareCode } from './report-grant-fields';

type Props = { document: WorkDocumentView; layout: ReportLayout; disabled?: boolean };

export function ReportPublishButton({ document, layout, disabled }: Props) {
    const advancedLabel = useTranslations('ReportShare')('advanced');
    const permissions = useOrganizationPermissions();
    const [open, setOpen] = useState(false);
    if (!permissions?.report?.read) return null;
    const canPublish =
        permissions.report.write &&
        (permissions.report.shareInternal || (!isDesktopRuntime() && permissions.report.sharePublic)) &&
        !disabled &&
        !document.archivedAt &&
        document.status === 'ready';
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" data-testid="report-publish">
                    <Share2 />
                    {advancedLabel}
                </Button>
            </DialogTrigger>
            {open && <PublicationDialog key={document.id + ':' + document.revision + ':' + layout} document={document} layout={layout} disabled={!canPublish} />}
        </Dialog>
    );
}

function PublicationDialog({ document, layout, disabled }: Props) {
    const t = useTranslations('ReportPublish');
    const g = useTranslations('ReportGrant');
    const sharing = useWorkReportStage('P4');
    const [selection, setSelection] = useState<ReaderSelection>({});
    const access = useOrganizationPermissions();
    const memberSettings = access?.work?.read && access.work.write ? { ...initialSettings, actions: ['ask' as const] } : initialSettings;
    const [settings, updateSettings] = useState(access?.report.shareInternal ? memberSettings : initialSettings);
    const setSettings: typeof updateSettings = settings => {
        setSelection({});
        updateSettings(settings);
    };
    const [previewAs, setPreviewAs] = useState('0');
    const layouts = useTranslations('ReportLayouts');
    const locale = normalizeLocale(useLocale());
    const { organization } = useParams<{ organization: string }>();
    const version = document.version ?? document.revision;
    const client = useQueryClient();
    const queryKey = ['report-shares', organization, document.id];
    const endpoint = '/api/work-documents/' + encodeURIComponent(document.id) + '/shares';
    const [kind, setKind] = useState<ReportShareKind>(access?.report.shareInternal ? 'member' : 'link');
    const [target, setTarget] = useState('');
    const password = useRef<HTMLInputElement>(null);
    const [title, setTitle] = useState('');
    const [days, setDays] = useState('7');
    const [itemIds, setItems] = useState<string[]>([]);
    const items = useMemo(() => {
        try {
            return publishableItems(document.content, layout);
        } catch {
            return [];
        }
    }, [document.content, layout]);
    const preview = useMemo(() => {
        if (!itemIds.length) return '';
        try {
            const scope = settings.scope && settings.viewers ? { ...settings.scope, values: settings.viewers[Number(previewAs)]?.values ?? [] } : settings.scope;
            return projectPublication(document.content, {
                title: title.trim(),
                version,
                layout,
                itemIds,
                locale,
                scope,
                allowFilter: settings.allowFilter,
                simulationId: settings.simulationId,
                scenario: settings.scenario,
                selection,
            });
        } catch {
            return '';
        }
    }, [document.content, title, version, layout, itemIds, locale, settings, previewAs, selection]);
    const list = useQuery({
        queryKey,
        queryFn: async ({ signal }) => {
            const response = await authFetch(endpoint, { signal });
            if (!response.ok) throw new Error();
            const data: { shares: ReportShareSummary[] } = await response.json();
            return data.shares;
        },
    });
    const create = useMutation({
        gcTime: 0,
        mutationFn: async () => {
            const audience =
                kind === 'member' ? { email: target } : kind === 'embed' ? { origin: target } : kind === 'link' ? { password: password.current?.value || undefined } : {};
            const response = await authFetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    revision: document.revision,
                    title: title.trim(),
                    itemIds,
                    kind,
                    layout,
                    locale,
                    days: Number(days),
                    ...audience,
                    ...(settings === initialSettings ? {} : settings),
                }),
            });
            if (!response.ok) throw new Error(String(response.status));
            const { path, share }: { path: string; share: ReportShareSummary } = await response.json();
            return { id: share.id, dynamic: share.dynamic, text: shareCode(share, path) };
        },
        onSettled: () => client.invalidateQueries({ queryKey }),
    });
    const revoke = useMutation({
        mutationFn: async (shareId: string) => {
            const response = await authFetch(endpoint, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shareId }) });
            if (!response.ok) throw new Error();
        },
        onSuccess: (_, id) => {
            if (id === create.data?.id) create.reset();
            return client.invalidateQueries({ queryKey });
        },
    });
    return (
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
                <DialogTitle>{t('action')}</DialogTitle>
                <DialogDescription>{t('description', { version, layout: layouts(layout) })}</DialogDescription>
            </DialogHeader>
            {isDesktopRuntime() && <p className="text-muted-foreground text-xs">{t('local')}</p>}
            <p className="text-muted-foreground text-xs">{g('service', { origin: window.location.origin })}</p>
            {disabled || !sharing ? (
                <p className="text-muted-foreground text-sm">{t('unavailable')}</p>
            ) : create.data ? (
                <div className="space-y-2">
                    <p className="text-sm">{create.data.dynamic ? g('audienceId', { id: create.data.id }) : t('once')}</p>
                    {kind === 'embed' ? (
                        <EmbedCode value={create.data.text} />
                    ) : (
                        <div className="flex gap-2">
                            <Input readOnly aria-label={t('result')} value={create.data.text} onFocus={event => event.target.select()} data-testid="report-publication-link" />
                            <Button
                                onClick={async () => {
                                    try {
                                        await navigator.clipboard.writeText(create.data.text);
                                        toast.success(t('copied'));
                                    } catch {
                                        toast.error(t('copyManual'));
                                    }
                                }}
                            >
                                {t('copy')}
                            </Button>
                        </div>
                    )}
                    <Button size="sm" variant="outline" onClick={() => create.reset()}>
                        {t('another')}
                    </Button>
                </div>
            ) : !items.length ? (
                <p className="text-muted-foreground text-sm">{t('empty')}</p>
            ) : (
                <form
                    className="space-y-3"
                    onSubmit={event => {
                        event.preventDefault();
                        if (preview && title.trim() && !create.isPending) create.mutate();
                    }}
                >
                    <fieldset disabled={create.isPending} className="grid min-w-0 gap-3 text-sm">
                        <Input required maxLength={160} value={title} placeholder={t('title')} aria-label={t('title')} onChange={event => setTitle(event.target.value)} />
                        <div className="flex flex-wrap gap-2">
                            <Select
                                value={kind}
                                onValueChange={value => {
                                    if (value === 'member' || value === 'organization' || value === 'link' || value === 'embed') setKind(value);
                                    const base = value === 'member' || value === 'organization' ? memberSettings : initialSettings;
                                    setSettings(current =>
                                        current.scope || current.follow ? { ...base, scope: current.scope, follow: current.follow, allowFilter: current.allowFilter } : base,
                                    );
                                    setTarget('');
                                }}
                            >
                                <SelectTrigger aria-label={t('audience')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {(['member', 'organization', 'link', 'embed'] as const)
                                        .filter(key =>
                                            key === 'member' || key === 'organization' ? access?.report.shareInternal : !isDesktopRuntime() && access?.report.sharePublic,
                                        )
                                        .map(key => (
                                            <SelectItem key={key} value={key}>
                                                {t(key)}
                                            </SelectItem>
                                        ))}
                                </SelectContent>
                            </Select>
                            <Select value={days} onValueChange={setDays}>
                                <SelectTrigger aria-label={t('validity')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {['1', '7', '30'].map(value => (
                                        <SelectItem key={value} value={value}>
                                            {t('days', { count: Number(value) })}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        {(kind === 'member' || kind === 'embed') && (
                            <Input
                                type={kind === 'member' ? 'email' : 'url'}
                                required
                                value={target}
                                onChange={event => setTarget(event.target.value)}
                                placeholder={kind === 'member' ? t('email') : 'https://portal.example.com'}
                                aria-label={kind === 'member' ? t('email') : t('origin')}
                            />
                        )}
                        {kind === 'link' && (
                            <Input
                                ref={password}
                                type="password"
                                autoComplete="new-password"
                                minLength={8}
                                maxLength={128}
                                aria-label={t('password')}
                                placeholder={t('optionalPassword')}
                            />
                        )}
                        <p className="text-xs text-muted-foreground">{t(`${kind}Hint`)}</p>
                        <GrantRights kind={kind} value={settings} onChange={v => setSettings({ ...settings, ...v })} />
                        {kind === 'member' && (
                            <MemberRightsPreview key={JSON.stringify([target, settings.role, settings.actions])} endpoint={endpoint} rights={settings} email={target} />
                        )}
                        <div className="flex max-h-32 flex-wrap gap-3 overflow-y-auto">
                            {items.map(({ placement, visual }) => (
                                <label key={placement.id} className="flex min-w-0 items-center gap-2">
                                    <Checkbox
                                        checked={itemIds.includes(placement.id)}
                                        onCheckedChange={selected => setItems(old => (selected === true ? [...old, placement.id] : old.filter(id => id !== placement.id)))}
                                    />
                                    <span className="truncate">{visual.title}</span>
                                </label>
                            ))}
                        </div>
                        <ScopeFields
                            settings={settings}
                            setSettings={setSettings}
                            items={items.filter(item => itemIds.includes(item.placement.id))}
                            embed={kind === 'embed'}
                            preview={previewAs}
                            setPreview={v => {
                                setSelection({});
                                setPreviewAs(v);
                            }}
                        />
                        {preview && (
                            <ReaderControlFields
                                key={JSON.stringify(preview.controls)}
                                controls={preview.controls}
                                apply={value => {
                                    setSelection(value);
                                    if (settings.scenario) updateSettings({ ...settings, scenario: value.values });
                                }}
                            />
                        )}
                        {preview && settings.simulationId && (
                            <label className="flex items-center gap-2">
                                <Checkbox
                                    checked={!!settings.scenario}
                                    onCheckedChange={state =>
                                        updateSettings({ ...settings, scenario: state === true ? preview.controls.inputs.map(input => input.value) : undefined })
                                    }
                                />
                                {g('publishScenario')}
                            </label>
                        )}
                        {!preview && (selection.narrow || selection.values) && (
                            <Button type="button" variant="outline" onClick={() => setSelection({})}>
                                {g('reset')}
                            </Button>
                        )}
                        {preview && <iframe className="h-64 w-full rounded-md border" title={t('preview')} sandbox="" srcDoc={preview.html} />}
                        {itemIds.length > 0 && !preview && <p className="text-sm text-destructive">{g('invalid')}</p>}
                        <div className="flex items-center justify-end gap-3">
                            {create.isError && (
                                <p role="alert" className="text-destructive text-sm">
                                    {t(create.error.message === '403' ? 'denied' : 'failed')}
                                </p>
                            )}
                            <Button
                                type="submit"
                                data-testid="report-publication-create"
                                disabled={!title.trim() || !preview || create.isPending || itemIds.length > 50 || Boolean(settings.viewers && !settings.portalPublicKey?.trim())}
                            >
                                {kind === 'member' || kind === 'organization' ? g('grantAccess') : kind === 'embed' ? g('publishEmbed') : t('create')}
                            </Button>
                        </div>
                    </fieldset>
                </form>
            )}
            <section className="grid gap-2 border-t pt-3">
                <h3 className="text-sm font-medium">{t('active')}</h3>
                {list.isError || revoke.isError ? (
                    <p role="alert" className="text-sm text-destructive">
                        {t('failed')}
                    </p>
                ) : null}
                {list.data?.length === 0 && <p className="text-xs text-muted-foreground">{t('none')}</p>}
                {list.data?.map(share => (
                    <div className="flex flex-wrap items-center justify-between gap-3 text-sm" key={share.id}>
                        <div className="min-w-0 break-words">
                            <p>
                                {share.title} · v{share.version} · {layouts(share.layout)}
                                {share.dynamic && ' · ' + g('dynamic')}
                                {share.follow && ' · ' + g('follow')}
                            </p>
                            <p className="text-xs text-muted-foreground">
                                {share.protected ? t('locked') : t(share.kind)} {share.email ?? share.origin} ·{' '}
                                {t('expires', { date: new Date(share.expiresAt).toLocaleString(locale) })}
                            </p>
                        </div>
                        {sharing && !share.restricted && share.kind !== 'embed' && share.actions?.includes('subscribe') && (
                            <ReportSubscribeButton
                                external={share.kind === 'link'}
                                canDownload={share.actions.includes('download')}
                                protectedLink={share.protected}
                                shareId={share.id}
                                documentId={document.id}
                            />
                        )}
                        <Button type="button" size="sm" variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate(share.id)}>
                            {t('revoke')}
                        </Button>
                        {!disabled && !share.restricted && <ManageShare share={share} endpoint={endpoint} queryKey={queryKey} />}
                    </div>
                ))}
            </section>
        </DialogContent>
    );
}
