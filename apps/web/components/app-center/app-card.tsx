'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useSetAtom } from 'jotai';
import { Download, History, Info, LoaderCircle, MoreHorizontal, Settings2, ShieldCheck, type LucideIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DatabaseTypeIcon, getDatabaseTypeMeta } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { connectionOpenAtom } from '@/app/(app)/[organization]/connections/states';
import { BackendSettings, BackendPermissions } from './backend-settings';
import { OpenConnectionApp } from './open-connection';
import { AppScreenshots } from './app-screenshots';
import { LocalInstall, NativeApproval } from './local-install';
import { appScreenshots, installStatus, isUpdateAvailable, type AppListing } from '@/lib/apps/catalog';
import { standalonePath } from '@/lib/apps/navigation';
import { useAppError } from '@/lib/apps/client';
import { useAppsClient } from '@/lib/apps/transport';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/registry/new-york-v4/ui/accordion';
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
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Card } from '@/registry/new-york-v4/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Progress } from '@/registry/new-york-v4/ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import { supportsStandalone, type AppAction, type AppJob, type AppSnapshot } from '@getdory/app-protocol';

import { capabilityLabels } from '@/lib/apps/permissions';

type ConfirmAction = 'install' | 'update' | 'rollback' | 'disable' | 'uninstall';

const iconActionClass = 'size-7 text-muted-foreground hover:text-primary focus-visible:text-primary';

function deviceLabel(platform: string, arch: string) {
    if (platform === 'darwin') return arch === 'arm64' ? 'macOS · Apple Silicon' : `macOS · ${arch}`;
    const system = platform === 'linux' ? 'Linux' : platform === 'win32' ? 'Windows' : platform;
    return `${system} · ${arch}`;
}

type AppProps = {
    item: AppListing;
    apps: AppSnapshot;
    mediaLoading: boolean;
    onPick?: (appId: string) => void;
    showDetails?: () => void;
    pending?: AppAction;
    error: unknown;
    run: (action: AppAction, nativeApproved?: boolean) => void;
};

function DetailSection({ id, icon: Icon, title, children }: { id: string; icon: LucideIcon; title: ReactNode; children: ReactNode }) {
    return (
        <AccordionItem value={id}>
            <AccordionTrigger className="py-3.5 hover:no-underline hover:text-primary">
                <span className="flex min-w-0 items-center gap-2.5">
                    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    {title}
                </span>
            </AccordionTrigger>
            <AccordionContent className="min-w-0 space-y-4 sm:pl-6.5">{children}</AccordionContent>
        </AccordionItem>
    );
}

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
            <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className={iconActionClass} aria-label={label} onClick={onInstall} />}>
                <Download className="size-4" strokeWidth={1.75} />
            </TooltipTrigger>
            <TooltipContent sideOffset={4}>{label}</TooltipContent>
        </Tooltip>
    );
}

export function Installation({ job, cancel }: { job: AppJob; cancel?: () => void }) {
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

export function AppCard({ item, apps, mediaLoading, onPick, showDetails, pending, error, run }: AppProps) {
    const { id, installed, compatible, release, media } = item;
    const manifest = installed?.manifest;
    const { organization } = useParams<{ organization: string }>();
    const name = manifest?.name ?? release?.name ?? id;
    const driver = manifest?.type === 'datasource' ? manifest.driver.name : release?.type === 'datasource' ? release.driverName : undefined;
    const publisher = manifest?.publisher ?? release?.publisher;
    const version = manifest?.version ?? release?.version;
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const backend = useTranslations('AppBackend');
    const client = useAppsClient();
    const locale = useLocale();
    const access = useOrganizationPermissions();
    const errorLabel = useAppError();
    const openDialog = useSetAtom(connectionOpenAtom);
    const createConnection = () => (onPick ? onPick(id) : openDialog({ appId: id }));
    const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
    const [nativeApproved, setNativeApproved] = useState(false);
    const update = compatible && manifest && release && isUpdateAvailable(manifest.version, release.version);
    const connections = apps.connections.filter(connection => connection.appId === id);
    const canManage = apps.capabilities?.canManageApps ?? access?.workspace.write;
    const server = apps.capabilities?.runtime === 'server';
    const impact = apps.impact?.[id];
    const canCreate = access?.connection.create && access.data.read && apps.capabilities?.canBindDirectory !== false;
    const canConnect = installed?.enabled && manifest?.type === 'datasource' && canCreate;
    const details = update ? release : (manifest ?? release);
    const native = details?.type === 'datasource';
    const local = installed?.source === 'local';
    const nativeBlocked = canManage && local && native && !apps.nativeTrust;
    const approveRollback = local && native && confirm === 'rollback';
    const localBadge = local && <Badge variant="outline">{t('localSource')}</Badge>;
    const features = details?.type === 'datasource' ? ('driver' in details ? details.driver : details) : undefined;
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
        <span className={showDetails ? 'grid size-12 shrink-0 place-items-center' : 'grid size-16 shrink-0 place-items-center'}>
            <DatabaseTypeIcon
                type={driver ?? name}
                icon={installed?.icon ?? media?.icon}
                className={showDetails ? 'max-h-12 max-w-12 rounded-lg' : 'max-h-16 max-w-16 rounded-xl'}
                fallbackLabel={name}
                fallbackClassName={showDetails ? 'text-lg' : 'text-2xl'}
            />
        </span>
    );
    const state = installed && !installed.enabled && <Badge variant="secondary">{t('inactive')}</Badge>;
    const standalone =
        !onPick && !server && client?.openStandalone && access?.connection.read && access.data.read && installed?.enabled && supportsStandalone(installed.manifest)
            ? installed.manifest
            : undefined;
    const install = () => (release?.backend && !onPick ? setConfirm('install') : run('install'));
    const installLabel = t(retry ? 'retry' : showDetails ? 'install' : 'installAndUse');
    const actions = (
        <div className={job ? 'relative w-full' : `relative flex min-w-0 flex-wrap items-center gap-1 empty:hidden ${showDetails ? 'w-auto shrink-0 justify-end' : ''}`}>
            {job ? (
                <Installation job={job} cancel={canManage && pending !== 'cancel' ? () => run('cancel') : undefined} />
            ) : pending ? (
                <LoaderCircle className="size-4 animate-spin" aria-label={t('working')} />
            ) : !installed ? (
                compatible &&
                !item.driverConflict &&
                (canManage && (!onPick || canCreate) ? (
                    onPick ? (
                        <Button
                            type="button"
                            variant={showDetails ? 'ghost' : 'default'}
                            size={showDetails ? 'icon-sm' : 'sm'}
                            className={showDetails ? 'mr-1 text-muted-foreground hover:text-primary' : undefined}
                            aria-label={installLabel}
                            title={installLabel}
                            onClick={install}
                        >
                            <Download />
                            {!showDetails && installLabel}
                        </Button>
                    ) : (
                        <InstallButton compact={Boolean(showDetails)} retry={retry} onInstall={install} />
                    )
                ) : (
                    <span className="text-xs text-muted-foreground">{t(server && !canManage ? 'adminInstall' : 'denied')}</span>
                ))
            ) : onPick ? (
                canConnect ? (
                    <Button type="button" size="sm" onClick={createConnection}>
                        {t('newConnection')}
                    </Button>
                ) : (
                    <span className="text-xs text-muted-foreground">{t(installed.enabled ? 'denied' : 'disabled')}</span>
                )
            ) : (
                <>
                    {standalone && (
                        <Link href={standalonePath(organization, id, standalone.workspace.defaultView)} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                            {t('open')}
                        </Link>
                    )}
                    {update && canManage && (!showDetails || installed.enabled) && (
                        <Button type="button" size="sm" variant={showDetails ? 'default' : 'outline'} onClick={() => setConfirm('update')}>
                            {t(retry ? 'retry' : 'update')}
                        </Button>
                    )}
                    {!installed.enabled && canManage ? (
                        <Button type="button" disabled={nativeBlocked} size="sm" onClick={() => run('enable')}>
                            {t('enable')}
                        </Button>
                    ) : !showDetails && installed.enabled && manifest?.type === 'connection' ? (
                        <OpenConnectionApp manifest={manifest} />
                    ) : !showDetails && !standalone && canConnect ? (
                        <Button type="button" size="sm" onClick={createConnection}>
                            {t('newConnection')}
                        </Button>
                    ) : null}
                    {local && canManage && !onPick && !showDetails && <LocalInstall apps={apps} appId={id} />}
                    {(canManage || ((showDetails || standalone) && canConnect)) && (
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className={`${iconActionClass} ${showDetails ? 'ml-auto' : ''}`}
                                        aria-label={tc('More actions')}
                                    />
                                }
                            >
                                <MoreHorizontal className="size-4" strokeWidth={1.75} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                {(showDetails || standalone) && canConnect && <DropdownMenuItem onClick={createConnection}>{t('newConnection')}</DropdownMenuItem>}
                                {canManage && (
                                    <>
                                        {installed.enabled && <DropdownMenuItem onClick={() => setConfirm('disable')}>{t('disable')}</DropdownMenuItem>}
                                        {installed.lastGoodVersion && (
                                            <DropdownMenuItem disabled={nativeBlocked} onClick={() => setConfirm('rollback')}>
                                                {t('rollback')}
                                            </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem variant="destructive" onClick={() => setConfirm('uninstall')}>
                                            {t('uninstall')}
                                        </DropdownMenuItem>
                                    </>
                                )}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </>
            )}
        </div>
    );

    function compatibilityMessage() {
        if (compatible || !release || (onPick && installed)) return null;
        switch (item.incompatibility) {
            case 'hostVersion':
                return t(server ? 'upgradeServer' : installed ? 'upgradeDoryToUpdate' : 'upgradeDoryToInstall');
            case 'platform':
                return t('noBuild', { device: deviceLabel(apps.platform, apps.arch) });
            case 'disabled':
                return t('unavailable');
            default:
                return t('incompatible');
        }
    }

    const message = compatibilityMessage();
    const feedback = (
        <>
            {item.driverConflict && <p className="text-sm text-muted-foreground">{t('driverConflict')}</p>}
            {message && <p className="text-sm text-muted-foreground">{message}</p>}
            {nativeBlocked && <p className="text-sm text-muted-foreground">{t('nativeTrustRequired')}</p>}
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
                if (!open) {
                    setConfirm(null);
                    setNativeApproved(false);
                }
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
                {approveRollback && <NativeApproval checked={nativeApproved} onChange={setNativeApproved} />}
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
                        disabled={approveRollback && (nativeBlocked || !nativeApproved)}
                        onClick={() => {
                            if (confirm) run(confirm, approveRollback ? nativeApproved : undefined);
                        }}
                    >
                        {confirm && t(confirm)}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );

    if (onPick && showDetails) {
        const downloadable = !installed && compatible && !item.driverConflict && canManage && canCreate;
        return (
            <div className="min-w-0 rounded-lg border bg-card transition-colors hover:border-primary/40 hover:bg-muted/50" data-testid={`app-${id}`}>
                <div className="flex items-center">
                    <Button
                        type="button"
                        variant="ghost"
                        data-app-id={id}
                        data-testid={`app-details-${id}`}
                        onClick={showDetails}
                        title={`${name} · ${publisher}`}
                        className="h-14 min-w-0 flex-1 justify-start gap-3 pr-1 pl-3 hover:bg-transparent"
                    >
                        <span className="grid size-6 shrink-0 place-items-center">
                            <DatabaseTypeIcon type={driver} icon={installed?.icon ?? media?.icon} className="rounded-md" fallbackLabel={driver} />
                        </span>
                        <span className="truncate">{driver}</span>
                    </Button>
                    {job || pending ? <LoaderCircle className="mr-3 size-4 shrink-0 animate-spin text-primary" aria-label={t('working')} /> : downloadable ? actions : null}
                </div>
                <div className="px-3 pb-2 empty:hidden">
                    {!job && !pending && !downloadable && actions}
                    {feedback}
                </div>
            </div>
        );
    }
    if (showDetails) {
        return (
            <Card
                className="relative min-w-0 gap-4 p-5 shadow-none transition-colors hover:border-primary/50"
                data-testid={`app-${id}`}
                data-installed={installed?.enabled && !job ? true : undefined}
            >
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
                            <p className="truncate text-sm text-muted-foreground">{publisher}</p>
                            {localBadge}
                            {state}
                        </div>
                    </div>
                </div>
                <p className="line-clamp-2 min-h-10 text-sm leading-5 text-muted-foreground">
                    {release?.description ?? driver ?? (manifest?.type === 'connection' && manifest.target.drivers.map(id => getDatabaseTypeMeta(id).label).join(' · '))}
                </p>
                {feedback}
                <div className="mt-auto flex min-h-8 min-w-0 flex-wrap items-center justify-end gap-2">
                    {!job && <span className="mr-auto text-xs text-muted-foreground">v{version}</span>}
                    {actions}
                </div>
                {confirmation}
            </Card>
        );
    }

    const capabilities = details?.type === 'connection' ? details.permissions : features?.capabilities;
    const capabilityItems = [
        ...(capabilities ?? []).map(id => ({ id, label: t(capabilityLabels[id]) })),
        ...(features?.methods ?? []).map(id => ({ id, label: id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()) })),
    ];
    const size = release && new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(release.size / 1_000_000);
    const device = deviceLabel(release?.platform ?? apps.platform, release?.arch ?? apps.arch);
    return (
        <article data-testid="app-detail" className="min-w-0 space-y-5">
            <header className="flex flex-wrap items-center gap-4">
                {logo}
                <div className="min-w-0 flex-1 basis-44 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{name}</h1>
                        {state}
                        {localBadge}
                    </div>
                    <p className="text-sm wrap-anywhere text-muted-foreground">
                        {publisher} · v{version}
                    </p>
                </div>
                <div className={job ? 'w-full max-w-xs' : 'max-w-full'}>{actions}</div>
            </header>
            <div className="space-y-2.5">
                {release?.description && <p className="max-w-3xl text-sm leading-relaxed">{release.description}</p>}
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
                {details?.apiVersion === 2 && <p className="text-sm text-muted-foreground">{t('remoteWarning')}</p>}
                {feedback}
            </div>
            {release && <AppScreenshots key={release.sha256} name={name} appId={release.id} sha256={release.sha256} images={appScreenshots(item)} mediaLoading={mediaLoading} />}
            <Accordion multiple defaultValue={['information']} className="border-y">
                {(capabilityItems.length > 0 || details?.backend) && (
                    <DetailSection id="permissions" icon={ShieldCheck} title={t('permissionsAndCapabilities')}>
                        {capabilityItems.length > 0 && (
                            <div className="space-y-2">
                                <p className="font-medium">{t(native ? 'driverCapabilities' : 'connectionPermissions')}</p>
                                <ul className="flex flex-wrap gap-1.5">
                                    {capabilityItems.map(({ id, label }) => (
                                        <li key={id} className="min-w-0">
                                            <Badge variant="secondary" className="max-w-full wrap-anywhere whitespace-normal">
                                                {label}
                                            </Badge>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {details?.backend && <BackendPermissions backend={details.backend} previous={update ? manifest?.backend : undefined} />}
                    </DetailSection>
                )}
                {!onPick && installed?.enabled && manifest?.backend && client?.backendManage && access && (
                    <DetailSection id="settings" icon={Settings2} title={backend('settings')}>
                        <BackendSettings manifest={manifest} apps={apps} client={client} />
                    </DetailSection>
                )}
                {release?.changelog && (
                    <DetailSection
                        id="changes"
                        icon={History}
                        title={
                            <>
                                {t('whatsNew')}
                                <span className="font-normal text-muted-foreground">v{release.version}</span>
                            </>
                        }
                    >
                        <p className="max-w-3xl leading-relaxed wrap-anywhere whitespace-pre-wrap">{release.changelog}</p>
                    </DetailSection>
                )}
                <DetailSection id="information" icon={Info} title={t('information')}>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 wrap-anywhere">
                        <dt className="text-muted-foreground">{tc('ConnectionContent.Type')}</dt>
                        <dd>
                            {t(native ? 'dataSourceApp' : 'connectionApp')}
                            {driver && ' · ' + driver}
                        </dd>
                        <dt className="text-muted-foreground">{t('compatibility')}</dt>
                        <dd>{device}</dd>
                        {local && (
                            <>
                                <dt className="text-muted-foreground">ID</dt>
                                <dd>{id}</dd>
                            </>
                        )}
                        {size && (
                            <>
                                <dt className="text-muted-foreground">{t('downloadSize')}</dt>
                                <dd>{size}</dd>
                            </>
                        )}
                    </dl>
                </DetailSection>
            </Accordion>
            {confirmation}
        </article>
    );
}
