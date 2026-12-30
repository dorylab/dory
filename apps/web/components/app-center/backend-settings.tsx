'use client';

import { useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { supportsBackend, type AppsClient, type CatalogEntry, type AppSnapshot, type BackendManifest, type BackendPermission, type Manifest } from '@getdory/app-protocol';
import { Database, Globe, ShieldCheck, Trash2 } from 'lucide-react';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useConnections } from '@/app/(app)/[organization]/connections/hooks/use-connections';
import { useAppError } from '@/lib/apps/client';
import { canUseConnectionApp } from '@/lib/apps/navigation';
import { capabilityLabels } from '@/lib/apps/permissions';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { RevokeAi } from './ai-access';
import { useBackendSettings, type BackendTarget } from './backend-access';

const accessLabels = {
    ...capabilityLabels,
    'ai.models.read': 'aiModels',
    'ai.embed': 'aiEmbed',
    'ai.rerank': 'aiRerank',
    'kv.read': 'kvRead',
    'kv.write': 'kvWrite',
    'config.read': 'configRead',
    'config.write': 'configWrite',
    'http.request': 'httpRequest',
    'data.export': 'exportData',
} as const satisfies Record<BackendPermission, string>;

export function BackendPermissions({ backend, previous }: { backend: NonNullable<CatalogEntry['backend']>; previous?: BackendManifest }) {
    const t = useTranslations('AppBackend');
    const app = useTranslations('AppCenter');
    const methods = Object.entries(backend.methods);
    return (
        <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2 font-medium">
                <ShieldCheck className="size-4" />
                {supportsBackend(backend) ? t('runtime') : backend.runtime}
                <Badge variant="outline">
                    {supportsBackend(backend) ? 'QuickJS · ' : ''}ABI {backend.abiVersion}
                </Badge>
            </div>
            <ul className="@container max-h-56 divide-y overflow-auto rounded-lg border px-3">
                {methods.map(([method, spec]) => {
                    const old = previous?.methods[method];
                    const changed = previous && JSON.stringify(old) !== JSON.stringify(spec);
                    return (
                        <li key={method} className="grid gap-1 py-2 wrap-anywhere @md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] @md:items-baseline @md:gap-4">
                            <span className="flex flex-wrap items-center gap-1.5">
                                <code className="text-xs">{method}</code>
                                {changed && <Badge variant="outline">{t('changed')}</Badge>}
                            </span>
                            <span className="text-muted-foreground">
                                {[
                                    ...spec.permissions.map(perm => (perm in capabilityLabels ? app(accessLabels[perm]) : t(accessLabels[perm]))),
                                    ...(spec.driverMethods ?? []),
                                    ...(spec.services ?? []),
                                ].join(' · ')}
                            </span>
                        </li>
                    );
                })}
                {Object.entries(backend.services ?? {}).map(([alias, spec]) => (
                    <li key={'service-' + alias} className="space-y-1 py-2 wrap-anywhere">
                        <span className="font-medium">
                            {spec.title} · {alias}
                        </span>{' '}
                        {previous && JSON.stringify(previous.services?.[alias]) !== JSON.stringify(spec) && <Badge variant="outline">{t('changed')}</Badge>}
                        {Object.entries(spec.operations).map(([name, op]) => (
                            <p key={name} className="break-all font-mono text-xs text-muted-foreground">
                                {op.method} {op.path}
                            </p>
                        ))}
                    </li>
                ))}
            </ul>
        </div>
    );
}
type Service = NonNullable<ReturnType<typeof useBackendSettings>['status']['data']>['services'][number];
function ServiceForm({ spec, service, settings }: { spec: NonNullable<BackendManifest['services']>[string]; service: Service; settings: ReturnType<typeof useBackendSettings> }) {
    const t = useTranslations('AppBackend');
    const tc = useTranslations('AppCenter');
    const [origin, setOrigin] = useState(service.origin ?? '');
    const [privateNetwork, setPrivate] = useState(false);
    const token = useRef<HTMLInputElement>(null);
    const { status, apply, mutation } = settings;
    const act = (action: string, extra?: object, secret?: string) => void apply({ action, service: service.service, ...extra }, secret).catch(() => {});
    const bind = () => {
        const secret = token.current?.value;
        if (token.current) token.current.value = '';
        act('bind', { origin: service.origin }, secret);
    };
    return (
        <fieldset className="space-y-3 rounded-lg border p-4" disabled={mutation.isPending}>
            <div className="flex flex-wrap items-center gap-2">
                <Globe className="size-4 text-muted-foreground" />
                <span className="font-medium">{spec.title}</span>
                <Badge variant="secondary">{t(service.configured ? 'configured' : 'notConfigured')}</Badge>
            </div>
            {status.data?.platformAdmin ? (
                <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            aria-label={t('endpoint')}
                            className="max-w-sm"
                            type="url"
                            placeholder="https://api.example.com"
                            value={origin}
                            onChange={e => setOrigin(e.target.value)}
                        />
                        <Button type="button" size="sm" variant="outline" disabled={!origin} onClick={() => act('allow', { origin, privateNetwork })}>
                            {t('allowOrigin')}
                        </Button>
                        {service.origin && (
                            <Button type="button" size="sm" variant="ghost" onClick={() => act('deny')}>
                                {t('removeOrigin')}
                            </Button>
                        )}
                    </div>
                    <label className="flex items-center gap-2 text-muted-foreground">
                        <Checkbox checked={privateNetwork} onCheckedChange={value => setPrivate(value === true)} />
                        {t('private')}
                    </label>
                    {service.configured && <p className="text-xs text-muted-foreground">{t('resetWarning')}</p>}
                </div>
            ) : (
                !service.origin && <p className="text-muted-foreground">{t('platformRequired')}</p>
            )}
            {service.origin && (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <p className="break-all text-muted-foreground">
                            {t('endpoint')} · {service.origin}
                        </p>
                        {(status.data?.admin || status.data?.platformAdmin) && (
                            <Button type="button" size="sm" variant="outline" onClick={() => act('test')}>
                                {t('test')}
                            </Button>
                        )}
                        {mutation.isSuccess && mutation.variables.service === service.service && mutation.variables.action === 'test' && (
                            <span role="status" className="text-xs text-muted-foreground">
                                {t('verified')}
                            </span>
                        )}
                    </div>
                    {status.data?.admin && (
                        <div className="flex flex-wrap items-center gap-2">
                            {spec.authentication === 'bearer' && (
                                <Input className="max-w-sm" ref={token} type="password" autoComplete="new-password" aria-label={t('token')} placeholder={t('token')} />
                            )}
                            <Button type="button" size="sm" variant="outline" onClick={bind}>
                                {t('bind')}
                            </Button>
                            {service.configured && (
                                <Button type="button" size="sm" variant="ghost" onClick={() => act('unbind')}>
                                    {t('unbind')}
                                </Button>
                            )}
                        </div>
                    )}
                    {service.configured && (
                        <div className="flex flex-wrap items-center gap-2">
                            <p className="text-muted-foreground">{t('sharing')}</p>
                            {status.data?.admin &&
                                (service.granted ? (
                                    <Button size="sm" variant="outline" onClick={() => act('revoke')}>
                                        {tc('revoke')}
                                    </Button>
                                ) : (
                                    <Button size="sm" variant="outline" onClick={() => act('grant', { bindingId: service.bindingId })}>
                                        {t('grant')}
                                    </Button>
                                ))}
                            {service.approved && (
                                <Button size="sm" variant="outline" onClick={() => act('withdraw')}>
                                    {t('withdraw')}
                                </Button>
                            )}
                            {service.granted && !service.approved && <span className="text-xs text-muted-foreground">{t('firstUse')}</span>}
                        </div>
                    )}
                </>
            )}
        </fieldset>
    );
}

function Controls({ target, backend }: { target: BackendTarget; backend: BackendManifest }) {
    const t = useTranslations('AppBackend');
    const app = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const locale = useLocale();
    const error = useAppError();
    const settings = useBackendSettings(target);
    const { status, mutation, apply } = settings;
    const [purge, setPurge] = useState<'personal' | 'shared' | null>(null);
    if (status.isError)
        return (
            <Button variant="outline" size="sm" onClick={() => void status.refetch()}>
                {app('retry')}
            </Button>
        );
    if (!status.isSuccess) return <DelayedLoader />;
    const data = status.data;
    const bytes = (value: number) => new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte' }).format(value);
    return (
        <Tabs defaultValue={data.services.length ? 'services' : 'storage'}>
            {Object.values(backend.methods).some(m => m.permissions.includes('ai.embed') || m.permissions.includes('ai.rerank')) && <RevokeAi {...target} />}
            {data.policy && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
                    <p className="flex-1 text-sm">{t(!data.policy.enabled ? 'orgDisabled' : data.policy.needsApproval ? 'orgPending' : 'orgEnabled')}</p>
                    {data.admin && (
                        <>
                            {(!data.policy.enabled || data.policy.needsApproval) && (
                                <Button
                                    size="sm"
                                    disabled={mutation.isPending}
                                    onClick={() => void apply({ action: 'policy', enabled: true, revision: data.policy?.revision }).catch(() => {})}
                                >
                                    {t('orgApprove')}
                                </Button>
                            )}
                            {data.policy.enabled && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={mutation.isPending}
                                    onClick={() => void apply({ action: 'policy', enabled: false, revision: data.policy?.revision }).catch(() => {})}
                                >
                                    {t('orgDisable')}
                                </Button>
                            )}
                        </>
                    )}
                </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <TabsList variant="line">
                    {data.services.length > 0 && <TabsTrigger value="services">{t('services')}</TabsTrigger>}
                    <TabsTrigger value="storage">{t('storage')}</TabsTrigger>
                    <TabsTrigger value="activity">{t('activity')}</TabsTrigger>
                </TabsList>
                <Button type="button" variant="ghost" size="sm" onClick={() => void status.refetch()}>
                    {app('refresh')}
                </Button>
            </div>
            {mutation.isError && (
                <p className="text-destructive" role="alert">
                    {mutation.error.message === 'CREDENTIALS_UNAVAILABLE' ? t('credentialsUnavailable') : error(mutation.error)}
                </p>
            )}
            <TabsContent value="services" className="space-y-3">
                {data.services.map(service => (
                    <ServiceForm key={service.service + service.bindingId} spec={backend.services![service.service]} settings={settings} service={service} />
                ))}
            </TabsContent>
            <TabsContent value="storage" className="divide-y rounded-lg border px-4">
                {(['personal', 'shared'] as const).map(kind => (
                    <div key={kind} className="flex items-center gap-2 py-3">
                        <Database className="size-4 text-muted-foreground" />
                        <div className="flex-1">
                            <p>{t(kind)}</p>
                            <p className="text-xs tabular-nums text-muted-foreground">
                                {bytes(data.usage[kind])} / {kind === 'personal' ? 10 : 1} MiB
                            </p>
                        </div>
                        {(kind === 'personal' || data.canEdit) && (
                            <Button size="sm" variant="outline" disabled={!data.usage[kind] || mutation.isPending} onClick={() => setPurge(kind)}>
                                <Trash2 />
                                {t('clear')}
                            </Button>
                        )}
                    </div>
                ))}
                <AlertDialog
                    open={!!purge}
                    onOpenChange={open => {
                        if (!open) setPurge(null);
                    }}
                >
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>
                                {t('clear')} · {purge && t(purge)}
                            </AlertDialogTitle>
                            <AlertDialogDescription>{t('purgeWarning')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>{tc('Cancel')}</AlertDialogCancel>
                            <AlertDialogAction onClick={() => void apply({ action: 'purge', shared: purge === 'shared' }).catch(() => {})}>{t('clear')}</AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </TabsContent>
            <TabsContent value="activity">
                {!data.activity.length ? (
                    <p className="text-muted-foreground">{t('noActivity')}</p>
                ) : (
                    <ul className="max-h-72 divide-y overflow-y-auto">
                        {data.activity.map((row, i) => (
                            <li key={i} className="flex flex-wrap items-center gap-3 py-2">
                                <time className="text-xs text-muted-foreground">{new Date(row.createdAt).toLocaleString(locale)}</time>
                                <code className="flex-1 text-xs">{row.method}</code>
                                {row.target && <span className="truncate text-xs">{row.target}</span>}
                                <span className="text-xs tabular-nums text-muted-foreground">
                                    {row.durationMs} ms · {bytes(row.bytes)}
                                </span>
                                <Badge variant={row.code === 'OK' ? 'secondary' : 'outline'}>{row.code}</Badge>
                            </li>
                        ))}
                    </ul>
                )}
            </TabsContent>
        </Tabs>
    );
}

export function BackendSettings({ manifest, apps, client }: { manifest: Manifest; apps: AppSnapshot; client: AppsClient }) {
    const app = useTranslations('AppCenter');
    const { data: access } = useCurrentOrganizationAccess();
    const sources = useConnections(access?.organizationId, manifest.type === 'connection' && !!access?.permissions.data.read && !!access.permissions.connection.read);
    const [selected, setSelected] = useState('');
    if (!manifest.backend || !access) return null;
    const options =
        manifest.type === 'connection'
            ? (sources.data ?? []).map(x => x.connection).filter(item => canUseConnectionApp(manifest, item, access))
            : apps.connections.filter(item => item.appId === manifest.id && item.available !== false);
    const current = options.find(item => item.id === selected) ?? options[0];
    return (
        <div className="space-y-3">
            {current && (
                <div className="flex flex-wrap items-center gap-3">
                    <span className="text-muted-foreground">{app('connection')}</span>
                    <Select value={current.id} onValueChange={value => value !== null && setSelected(value)}>
                        <SelectTrigger aria-label={app('connection')} className="max-w-full min-w-44">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {options.map(opt => (
                                <SelectItem key={opt.id} value={opt.id}>
                                    {opt.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            {current ? (
                <Controls key={current.id} target={{ appId: manifest.id, connectionId: current.id, client }} backend={manifest.backend} />
            ) : sources.isLoading ? (
                <DelayedLoader />
            ) : (
                <p className="text-muted-foreground">{app('noConnections')}</p>
            )}
        </div>
    );
}
