'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { EmbedCode } from './shared-code';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { grantActions, roleActions, type GrantAction, type GrantRole, type ReportGrantConfig } from '@dory/shared/types/report-grant';
import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { authFetch } from '@/lib/client/auth-fetch';
import { eligibleSimulations, type ReportShareKind, type ReportShareSummary, type publishableItems } from '@/lib/work-documents/report-publication';
import { dimensions } from '@/lib/work-documents/report-explore';
import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';

type Rights = { role: GrantRole; actions: GrantAction[] };
type Settings = ReportGrantConfig & Rights;
export const initialSettings: Settings = { role: 'viewer', actions: [], follow: false };

export function GrantRights({ kind, value, onChange }: { kind: ReportShareKind; value: Rights; onChange: (value: Rights) => void }) {
    const t = useTranslations('ReportGrant');
    const access = useOrganizationPermissions();
    const internal = kind === 'member' || kind === 'organization';
    const available = grantActions.filter(
        action => (internal && ((action !== 'external' && action !== 'embed') || !isDesktopRuntime())) || action === 'download' || (kind === 'link' && action === 'subscribe'),
    );
    const blocked = (action: GrantAction) =>
        (action === 'ask' && (!access?.work?.read || !access.work.write)) ||
        (action === 'download' && !access?.exports.run) ||
        ((action === 'external' || action === 'embed') && !access?.report.sharePublic) ||
        (action === 'delegate' && !access?.report.shareInternal);
    return (
        <div className="space-y-2 rounded-md border p-3">
            {internal && (
                <Select
                    value={value.role}
                    onValueChange={role => {
                        if (role === 'viewer' || role === 'editor' || role === 'manager')
                            onChange({ role, actions: roleActions[role].filter(action => available.includes(action) && !blocked(action)) });
                    }}
                >
                    <SelectTrigger aria-label={t('role')}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {(['viewer', 'editor', 'manager'] as const).map(key => (
                            <SelectItem key={key} value={key}>
                                {t(key)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            )}
            <div className="flex flex-wrap gap-3 text-sm">
                {available.map(action => (
                    <label key={action} className="inline-flex items-center gap-1.5">
                        <Checkbox
                            checked={value.actions.includes(action)}
                            disabled={blocked(action)}
                            onCheckedChange={checked =>
                                onChange({ role: value.role, actions: checked === true ? [...value.actions, action] : value.actions.filter(a => a !== action) })
                            }
                        />
                        {t(action)}
                    </label>
                ))}
            </div>
            {internal && <p className="text-xs text-muted-foreground">{t('effective')}</p>}
        </div>
    );
}

export function MemberRightsPreview({ endpoint, email, rights }: { endpoint: string; email: string; rights: Rights }) {
    const t = useTranslations('ReportGrant');
    const preview = useMutation({
        gcTime: 0,
        mutationFn: async () => {
            const response = await authFetch(endpoint, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'preview', email, role: rights.role, actions: rights.actions }),
            });
            if (!response.ok) throw new Error();
            return (await response.json()) as { actions: GrantAction[] };
        },
    });
    if (!email.trim()) return null;
    const unavailable = rights.actions.filter(action => !preview.data?.actions.includes(action));
    return (
        <section className="flex flex-wrap items-center gap-2 text-xs">
            <Button size="sm" type="button" variant="outline" disabled={preview.isPending} onClick={() => preview.mutate()}>
                {t('previewRights')}
            </Button>
            {preview.isError && (
                <p className="text-destructive" role="alert">
                    {t('blocked')}
                </p>
            )}
            {preview.data && <p>{[t('reader'), ...preview.data.actions.map(action => t(action))].join(' · ')}</p>}
            {preview.data && unavailable.length > 0 && (
                <p className="text-muted-foreground">
                    {t('orgLimits')} · {unavailable.map(action => t(action)).join(' · ')}
                </p>
            )}
        </section>
    );
}

export function ScopeFields({
    settings,
    setSettings,
    items,
    embed,
    preview,
    setPreview,
}: {
    settings: Settings;
    setSettings: (settings: Settings) => void;
    items: ReturnType<typeof publishableItems>;
    embed: boolean;
    preview: string;
    setPreview: (preview: string) => void;
}) {
    const t = useTranslations('ReportGrant');
    const options = dimensions(items.map(item => item.source)).filter(option => items.every(item => item.source.columns.includes(option.column)));
    const scope = settings.scope;
    const field = options.find(option => option.column === scope?.column);
    const viewers = settings.viewers;
    const simulations = eligibleSimulations(items);
    if (!items.length) return null;
    return (
        <div className="grid gap-2">
            <label className="flex items-center gap-2">
                <Checkbox checked={!!settings.follow} onCheckedChange={v => setSettings({ ...settings, follow: v === true })} />
                {t('follow')}
            </label>
            <p className="text-xs text-muted-foreground">{settings.follow ? t('followHint') : t('fixedHint')}</p>
            {(options.length > 0 || scope || embed) && (
                <Select
                    value={scope?.column ?? '__all__'}
                    onValueChange={column => {
                        if (column === null) return;
                        setSettings({
                            ...settings,
                            scope: column === '__all__' ? undefined : { column, values: [] },
                            allowFilter: undefined,
                            viewers: undefined,
                            portalPublicKey: undefined,
                        });
                        setPreview('');
                    }}
                >
                    <SelectTrigger aria-label={t('dimension')}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="__all__">{t('all')}</SelectItem>
                        {options.map(o => (
                            <SelectItem key={o.column} value={o.column}>
                                {t('limitedTo', { field: o.column })}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            )}
            {scope && field && (
                <>
                    <div className="flex max-h-28 flex-wrap gap-3 overflow-y-auto">
                        {field.values.map(value => (
                            <label key={value} className="inline-flex items-center gap-2">
                                <Checkbox
                                    checked={scope.values.includes(value)}
                                    onCheckedChange={selected =>
                                        setSettings({
                                            ...settings,
                                            scope: { column: scope.column, values: selected === true ? [...scope.values, value] : scope.values.filter(v => v !== value) },
                                            viewers: viewers?.map(viewer => ({ ...viewer, values: viewer.values.filter(v => v !== value) })),
                                        })
                                    }
                                />
                                {value}
                            </label>
                        ))}
                    </div>
                    <label className="flex items-center gap-2">
                        <Checkbox checked={Boolean(settings.allowFilter)} onCheckedChange={state => setSettings({ ...settings, allowFilter: state === true })} />
                        {t('allowFilter')}
                    </label>
                    {embed && (
                        <label className="flex items-center gap-2">
                            <Checkbox
                                checked={!!viewers}
                                onCheckedChange={v => {
                                    setSettings({ ...settings, viewers: v === true ? [{ subject: '', values: [] }] : undefined, portalPublicKey: undefined });
                                    setPreview('0');
                                }}
                            />
                            {t('dynamic')}
                        </label>
                    )}
                </>
            )}
            {(simulations.length > 0 || settings.simulationId) && (
                <label className="grid gap-1">
                    {t('allowSimulation')}
                    <Select
                        value={settings.simulationId ?? 'none'}
                        onValueChange={id => id !== null && setSettings({ ...settings, simulationId: id === 'none' ? undefined : id, scenario: undefined })}
                    >
                        <SelectTrigger aria-label={t('allowSimulation')}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="none">{t('noSimulation')}</SelectItem>
                            {simulations.map(item => (
                                <SelectItem key={item.placement.id} value={item.placement.id}>
                                    {item.visual.title}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </label>
            )}
            {items.some(item => item.visual.simulation) && !simulations.length && <p className="text-xs text-muted-foreground">{t('simulationHint')}</p>}
            {embed && !scope && <p className="text-xs text-muted-foreground">{t('dynamicHint')}</p>}
            {viewers && scope && (
                <>
                    <p className="text-xs text-muted-foreground">{t('portal')}</p>
                    <SmartCodeBlock
                        type="text"
                        label={t('key')}
                        value={settings.portalPublicKey ?? ''}
                        onValueChange={key => setSettings({ ...settings, portalPublicKey: key })}
                        copyLabel={t('copy')}
                    />
                    {viewers.map((viewer, index) => (
                        <div key={index} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                            <Input
                                required
                                className="max-w-52"
                                placeholder={t('subject')}
                                aria-label={t('subject')}
                                value={viewer.subject}
                                onChange={e => setSettings({ ...settings, viewers: viewers.map((v, i) => (i === index ? { ...v, subject: e.target.value } : v)) })}
                            />
                            {scope.values.map(value => (
                                <label key={value} className="inline-flex items-center gap-1">
                                    <Checkbox
                                        checked={viewer.values.includes(value)}
                                        onCheckedChange={checked =>
                                            setSettings({
                                                ...settings,
                                                viewers: viewers.map((v, i) =>
                                                    i === index ? { ...v, values: checked === true ? [...v.values, value] : v.values.filter(s => s !== value) } : v,
                                                ),
                                            })
                                        }
                                    />
                                    {value}
                                </label>
                            ))}
                            <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(String(index))}>
                                {t('inspect')}
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={viewers.length === 1}
                                onClick={() => {
                                    setSettings({ ...settings, viewers: viewers.filter((_, i) => i !== index) });
                                    setPreview('0');
                                }}
                            >
                                {t('remove')}
                            </Button>
                        </div>
                    ))}
                    <Button type="button" variant="outline" size="sm" onClick={() => setSettings({ ...settings, viewers: [...viewers, { subject: '', values: [] }] })}>
                        {t('add')}
                    </Button>
                    <p className="text-xs font-medium">{t('previewAs', { subject: viewers[Number(preview)]?.subject ?? '' })}</p>
                </>
            )}
        </div>
    );
}

type GrantLink = Pick<ReportShareSummary, 'id' | 'kind' | 'dynamic'>;
export function shareCode(share: GrantLink, path: string) {
    const url = new URL(path, window.location.origin).href;
    if (share.kind !== 'embed') return url;
    if (!share.dynamic) return `<iframe src="${url}" title="Dory" width="100%" height="640" referrerpolicy="origin" sandbox="allow-forms allow-downloads"></iframe>`;
    return `<iframe name="dory-${share.id}" title="Dory" width="100%" height="640" referrerpolicy="origin" sandbox="allow-forms allow-downloads"></iframe>\n<form action="${url}" method="POST" target="dory-${share.id}"><input type="hidden" name="assertion" value="{{SIGNED_JWT}}"><button type="submit">Dory</button></form>`;
}

type AccessEvent = { actor: string | null; operation: string; createdAt: string; baseRevision: number | null; savedRevision: number | null };
export function ManageShare({ share, endpoint, queryKey }: { share: ReportShareSummary; endpoint: string; queryKey: string[] }) {
    const t = useTranslations('ReportGrant');
    const p = useTranslations('ReportPublish');
    const sharing = useWorkReportStage('P4');
    const client = useQueryClient();
    const [rights, setRights] = useState<Rights>({ role: share.role ?? 'viewer', actions: share.actions ?? [] });
    const manage = useMutation({
        gcTime: 0,
        mutationFn: async (action: 'copy' | 'rotate' | 'rights' | 'events') => {
            const response = await authFetch(endpoint, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shareId: share.id, grantRevision: share.grantRevision, action, ...(action === 'rights' ? rights : {}) }),
            });
            if (!response.ok) throw new Error();
            return (await response.json()) as { share?: GrantLink; path?: string; events?: AccessEvent[]; ok?: boolean };
        },
        onSuccess: (_, action) => {
            if (action === 'rights' || action === 'rotate') void client.invalidateQueries({ queryKey });
        },
    });
    return (
        <details className="w-full space-y-2 text-sm">
            <summary className="cursor-pointer text-xs">{t('manage')}</summary>
            {sharing && <GrantRights kind={share.kind} value={rights} onChange={setRights} />}
            {sharing && share.kind === 'member' && share.email && <MemberRightsPreview key={JSON.stringify(rights)} endpoint={endpoint} email={share.email} rights={rights} />}
            <div className="flex flex-wrap gap-2">
                {(['rights', 'copy', 'rotate', 'events'] as const).map(key => (
                    <Button size="sm" type="button" variant="outline" key={key} disabled={manage.isPending || (!sharing && key !== 'events')} onClick={() => manage.mutate(key)}>
                        {t(key)}
                    </Button>
                ))}
            </div>
            {manage.data?.path &&
                manage.data.share &&
                (manage.data.share.kind === 'embed' ? (
                    <EmbedCode value={shareCode(manage.data.share, manage.data.path)} />
                ) : (
                    <Input readOnly value={shareCode(manage.data.share, manage.data.path)} onFocus={e => e.target.select()} aria-label={p('result')} />
                ))}
            {manage.data?.ok && <p>{t('saved')}</p>}
            {manage.isError && (
                <p role="alert" className="text-destructive">
                    {p('failed')}
                </p>
            )}
            {manage.data?.events && (
                <ol className="max-h-36 overflow-y-auto text-xs">
                    {!manage.data.events.length && <li>{t('none')}</li>}
                    {manage.data.events.map((event, i) => (
                        <li key={i}>
                            {new Date(event.createdAt).toLocaleString()} · {event.actor ?? '—'} · {event.operation}
                            {event.savedRevision ? ` · ${event.baseRevision} → ${event.savedRevision}` : ''}
                        </li>
                    ))}
                </ol>
            )}
        </details>
    );
}
