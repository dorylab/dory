'use client';

import { useState } from 'react';
import { useSetAtom } from 'jotai';
import { CircleCheck, Download, LoaderCircle, MoreHorizontal, ShieldAlert } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DatabaseTypeIcon, getDatabaseTypeMeta } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { connectionOpenAtom } from '@/app/(app)/[organization]/connections/states';
import { BackendSettings, BackendPermissions } from './backend-settings';
import { OpenConnectionApp } from './open-connection';
import { AppScreenshots } from './app-screenshots';
import { appScreenshots, installStatus, isUpdateAvailable, type AppListing } from '@/lib/apps/catalog';
import { useAppError } from '@/lib/apps/client';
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
import { Card } from '@/registry/new-york-v4/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Progress } from '@/registry/new-york-v4/ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { AppAction, AppJob, AppSnapshot } from '@getdory/app-protocol';

import { capabilityLabels } from '@/lib/apps/permissions';

type ConfirmAction = 'install' | 'update' | 'rollback' | 'disable' | 'uninstall';

type AppProps = {
    item: AppListing;
    apps: AppSnapshot;
    onPick?: (appId: string) => void;
    showDetails?: () => void;
    pending?: AppAction;
    error: unknown;
    run: (action: AppAction) => void;
};

function InstallButton({ compact, retry, onInstall }: { compact: boolean; retry: boolean; onInstall: () => void }) {
    const t = useTranslations('AppCenter');
    const label = t(retry ? 'retry' : 'install');
    if (!compact || retry) {
        return (
            <Button type="button" variant={compact ? 'outline' : 'default'} size={compact ? 'xs' : 'sm'} onClick={onInstall}>
                <Download />
                {label}
            </Button>
        );
    }

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-7 text-muted-foreground hover:text-primary focus-visible:text-primary"
                    aria-label={label}
                    onClick={onInstall}
                >
                    <Download className="size-4" strokeWidth={1.75} />
                </Button>
            </TooltipTrigger>
            <TooltipContent sideOffset={4}>{label}</TooltipContent>
        </Tooltip>
    );
}

function Installation({ job, cancel }: { job: AppJob; cancel?: () => void }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const status = installStatus(job);
    return (
        <div
            role="status"
            aria-live="polite"
            data-testid={`app-progress-${job.appId}`}
            data-phase={status.phase}
            className="flex h-8 w-full min-w-0 items-center gap-2 text-sm font-medium tabular-nums"
        >
            {status.phase === 'downloading' ? (
                <>
                    <Progress className="min-w-12 flex-1" value={status.percent} aria-label={t('downloading')} />
                    <span>{status.percent}%</span>
                    {cancel && (
                        <Button type="button" variant="outline" size="sm" onClick={cancel}>
                            {tc('Cancel')}
                        </Button>
                    )}
                </>
            ) : (
                <>
                    <LoaderCircle aria-hidden className="size-4 animate-spin text-primary" />
                    {t(status.phase)}
                </>
            )}
        </div>
    );
}

export function AppCard({ item, apps, onPick, showDetails, pending, error, run }: AppProps) {
    const { id, installed, compatible, release, media } = item;
    const manifest = installed?.manifest;
    const name = manifest?.name ?? release?.name ?? id;
    const driver = manifest?.type === 'datasource' ? manifest.driver.name : release?.type === 'datasource' ? release.driverName : undefined;
    const publisher = manifest?.publisher ?? release?.publisher;
    const version = manifest?.version ?? release?.version;
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const locale = useLocale();
    const access = useOrganizationPermissions();
    const errorLabel = useAppError();
    const openDialog = useSetAtom(connectionOpenAtom);
    const createConnection = () => (onPick ? onPick(id) : openDialog({ appId: id }));
    const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
    const update = compatible && manifest && release && isUpdateAvailable(manifest.version, release.version);
    const connections = apps.connections.filter(connection => connection.appId === id);
    const canManage = apps.capabilities?.canManageApps ?? access?.workspace.write;
    const server = apps.capabilities?.runtime === 'server';
    const impact = apps.impact?.[id];
    const canCreate = access?.connection.create && access.data.read && apps.capabilities?.canBindDirectory !== false;
    const canConnect = installed?.enabled && manifest?.type === 'datasource' && canCreate;
    const details = update ? release : (manifest ?? release);
    const native = details?.type === 'datasource';
    const features = details?.type === 'datasource' ? ('driver' in details ? details.driver : details) : undefined;
    const capabilities = details?.type === 'connection' ? details.permissions : features?.capabilities;
    const activeJob = apps.jobs?.find(current => current.appId === id);
    const job: AppJob | undefined =
        activeJob ??
        (pending === 'install' || pending === 'update'
            ? {
                  appId: id,
                  action: pending,
                  phase: manifest && manifest.version === release?.version ? 'finishing' : 'preparing',
                  received: 0,
                  total: 0,
              }
            : undefined);
    const retry = Boolean(error) && !String(error).endsWith('CANCELLED');
    const logo = (
        <span className={showDetails ? 'grid size-12 shrink-0 place-items-center' : 'grid size-20 shrink-0 place-items-center'}>
            <DatabaseTypeIcon
                type={driver ?? name}
                icon={installed?.icon ?? media?.icon}
                className={showDetails ? 'max-h-12 max-w-12 rounded-lg' : 'max-h-20 max-w-20 rounded-xl'}
                fallbackLabel={name}
                fallbackClassName={showDetails ? 'text-lg' : 'text-2xl'}
            />
        </span>
    );
    const state = installed && <Badge variant="secondary">{t(installed.enabled ? 'installed' : 'inactive')}</Badge>;
    const actions = (
        <div className={job ? 'relative w-full' : 'relative flex min-w-0 flex-wrap items-center gap-2 empty:hidden'}>
            {job ? (
                <Installation job={job} cancel={canManage && pending !== 'cancel' ? () => run('cancel') : undefined} />
            ) : pending ? (
                <LoaderCircle className="size-4 animate-spin" aria-label={t('working')} />
            ) : !installed ? (
                compatible &&
                (canManage ? (
                    <InstallButton compact={Boolean(showDetails)} retry={retry} onInstall={() => (release?.backend ? setConfirm('install') : run('install'))} />
                ) : (
                    server && <span className="text-xs text-muted-foreground">{t('adminInstall')}</span>
                ))
            ) : (
                <>
                    {update && canManage && (
                        <Button type="button" size="sm" variant={showDetails ? 'default' : 'outline'} onClick={() => setConfirm('update')}>
                            {t(retry ? 'retry' : 'update')} · v{release.version}
                        </Button>
                    )}
                    {(!showDetails || !update || !canManage) &&
                        (!installed.enabled && canManage ? (
                            <Button type="button" size="sm" onClick={() => run('enable')}>
                                {t('enable')}
                            </Button>
                        ) : installed.enabled && manifest?.type === 'connection' ? (
                            <OpenConnectionApp manifest={manifest} />
                        ) : showDetails && installed.enabled ? (
                            <span role="img" aria-label={t('installed')} title={t('installed')} className="grid size-7 place-items-center text-primary">
                                <CircleCheck aria-hidden className="size-4" />
                            </span>
                        ) : canConnect ? (
                            <Button type="button" size="sm" onClick={createConnection}>
                                {t('newConnection')}
                            </Button>
                        ) : null)}
                    {canManage && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button type="button" variant="outline" size="icon-sm" aria-label={tc('More actions')}>
                                    <MoreHorizontal />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {showDetails && canConnect && <DropdownMenuItem onSelect={createConnection}>{t('newConnection')}</DropdownMenuItem>}
                                {installed.enabled ? (
                                    <DropdownMenuItem onSelect={() => setConfirm('disable')}>{t('disable')}</DropdownMenuItem>
                                ) : (
                                    showDetails && update && <DropdownMenuItem onSelect={() => run('enable')}>{t('enable')}</DropdownMenuItem>
                                )}
                                {installed.lastGoodVersion && (
                                    <DropdownMenuItem onSelect={() => setConfirm('rollback')}>
                                        {t('rollback')} · v{installed.lastGoodVersion}
                                    </DropdownMenuItem>
                                )}
                                <DropdownMenuItem variant="destructive" onSelect={() => setConfirm('uninstall')}>
                                    {t('uninstall')}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </>
            )}
        </div>
    );

    const feedback = (
        <>
            {!compatible && release && <p className="text-sm text-muted-foreground">{t('noBuild', { platform: apps.platform, arch: apps.arch })}</p>}
            {error && !pending && !job ? (
                <p className="text-sm text-destructive" role="alert">
                    {errorLabel(error)}
                </p>
            ) : null}
        </>
    );
    const confirmation = (
        <AlertDialog
            open={Boolean(confirm)}
            onOpenChange={open => {
                if (!open) setConfirm(null);
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {confirm && t(confirm)} · {name}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {t(confirm === 'install' ? 'connectionPermissions' : confirm === 'uninstall' || confirm === 'disable' ? 'keepData' : 'closeSessions')}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {(confirm === 'install' || confirm === 'update') && release?.backend && <BackendPermissions backend={release.backend} previous={manifest?.backend} />}
                {impact && <p className="text-sm">{t('serverImpact', impact)}</p>}
                {!server && connections.length > 0 && (
                    <ul className="max-h-48 list-inside list-disc overflow-auto text-sm">
                        {connections.map(connection => (
                            <li key={connection.id} className="truncate">
                                {connection.name}
                            </li>
                        ))}
                    </ul>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel>{tc('Cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                        onClick={() => {
                            if (confirm) run(confirm);
                        }}
                    >
                        {confirm && t(confirm)}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );

    if (showDetails) {
        return (
            <Card className="relative min-w-0 gap-4 p-5 shadow-none transition-colors hover:border-primary/50" data-testid={`app-${id}`}>
                <div className="flex items-center gap-3">
                    {logo}
                    <div className="min-w-0 flex-1">
                        <h2 className="text-base font-semibold">
                            <button
                                type="button"
                                data-app-id={id}
                                data-testid={`app-details-${id}`}
                                onClick={showDetails}
                                className="block w-full cursor-pointer truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
                            >
                                {name}
                            </button>
                        </h2>
                        <div className="mt-0.5 flex items-center gap-2">
                            <p className="truncate text-sm text-muted-foreground">
                                {publisher} · {t(details?.type === 'datasource' ? 'dataSourceApp' : 'connectionApp')}
                            </p>
                            {!installed?.enabled && state}
                        </div>
                    </div>
                </div>
                <p className="line-clamp-2 min-h-10 text-sm leading-5 text-muted-foreground">{release?.description ?? driver}</p>
                {feedback}
                <div className="mt-auto flex min-h-8 flex-wrap items-center justify-between gap-2">
                    {!job && (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>v{version}</span>
                            {native && (
                                <span className="relative inline-flex items-center gap-1" title={t(server ? 'serverNativeWarning' : 'nativeWarning')}>
                                    <ShieldAlert className="size-3.5" />
                                    {t('native')}
                                </span>
                            )}
                        </div>
                    )}
                    {actions}
                </div>
                {confirmation}
            </Card>
        );
    }

    const size = release && new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(release.size / 1_000_000);
    const platform = release?.platform ?? apps.platform;
    const arch = release?.arch ?? apps.arch;
    const device = platform === 'linux' ? 'Linux · ' + arch : platform === 'darwin' && arch === 'arm64' ? 'macOS · Apple Silicon' : `${platform} · ${arch}`;
    return (
        <article data-testid="app-detail" className="min-w-0 space-y-7">
            <header className="flex flex-wrap items-center gap-5">
                {logo}
                <div className="min-w-0 flex-1 basis-56 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{name}</h1>
                        {state}
                    </div>
                    <p className="text-sm text-muted-foreground">{publisher}</p>
                    <p className="text-sm text-muted-foreground">
                        {t(details?.type === 'datasource' ? 'dataSourceApp' : 'connectionApp')} · {driver && driver + ' · '}v{version}
                    </p>
                </div>
                <div className={job ? 'w-full max-w-xs' : 'max-w-full'}>{actions}</div>
            </header>
            <div className="space-y-3">
                {release?.description && <p className="max-w-prose text-sm leading-relaxed">{release.description}</p>}
                {details?.type === 'connection' && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">{t('supportedDatabases')}</span>
                        {details.target.drivers.map(id => (
                            <Badge variant="secondary" key={id}>
                                {getDatabaseTypeMeta(id).label}
                            </Badge>
                        ))}
                    </div>
                )}
                {capabilities && (
                    <div className="space-y-1 text-sm">
                        <p className="font-medium">{t(native ? 'driverCapabilities' : 'connectionPermissions')}</p>
                        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                            {capabilities.map(id => (
                                <li key={id}>{t(capabilityLabels[id])}</li>
                            ))}
                            {features?.methods.map(method => (
                                <li key={method}>{method.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())}</li>
                            ))}
                        </ul>
                    </div>
                )}
                {native && (
                    <p className="flex items-start gap-2 text-sm text-muted-foreground">
                        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
                        {t(server ? 'serverNativeWarning' : 'nativeWarning')}
                    </p>
                )}
                {details?.backend && <BackendPermissions backend={details.backend} previous={update ? manifest?.backend : undefined} />}
                {feedback}
            </div>
            {installed?.enabled && manifest?.backend && <BackendSettings manifest={manifest} apps={apps} />}
            <AppScreenshots name={name} images={appScreenshots(item)} />
            {release?.changelog && (
                <section className="space-y-2 border-t pt-5">
                    <div className="flex items-baseline justify-between gap-2">
                        <h2 className="text-lg font-semibold">{t('whatsNew')}</h2>
                        <span className="text-sm text-muted-foreground">v{release.version}</span>
                    </div>
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{release.changelog}</p>
                </section>
            )}
            <section className="space-y-3 border-t pt-5">
                <h2 className="text-lg font-semibold">{t('information')}</h2>
                <dl className="grid grid-cols-[auto_1fr] gap-x-10 gap-y-3 text-sm">
                    <dt className="text-muted-foreground">{t('publisher')}</dt>
                    <dd>{publisher}</dd>
                    <dt className="text-muted-foreground">{t('compatibility')}</dt>
                    <dd>{device}</dd>
                    {size && (
                        <>
                            <dt className="text-muted-foreground">{t('downloadSize')}</dt>
                            <dd>{size}</dd>
                        </>
                    )}
                </dl>
            </section>
            {confirmation}
        </article>
    );
}
