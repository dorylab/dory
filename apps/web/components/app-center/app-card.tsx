'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import { Box, Download, MoreHorizontal, Plus, ShieldAlert } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DatabaseTypeIcon } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { connectionOpenAtom } from '@/app/(app)/[organization]/connections/states';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { isUpdateAvailable, type AppListing } from '@/lib/apps/catalog';
import { appsBridge, appsKey, useAppError } from '@/lib/apps/client';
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
import type { AppAction, AppSnapshot } from '@dory/app-protocol';

type ConfirmAction = 'update' | 'rollback' | 'disable' | 'uninstall';

export function AppCard({ item, apps, onPick }: { item: AppListing; apps: AppSnapshot; onPick?: (appId: string) => void }) {
    const { id, installed, compatible, release } = item;
    const manifest = installed?.manifest;
    const name = manifest?.name ?? release?.name;
    const driver = manifest?.driver?.name ?? release?.driverName;
    const version = manifest?.version ?? release?.version;
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const locale = useLocale();
    const access = useOrganizationPermissions();
    const errorLabel = useAppError();
    const client = useQueryClient();
    const openDialog = useSetAtom(connectionOpenAtom);
    const createConnection = () => (onPick ? onPick(id) : openDialog({ appId: id }));
    const [confirm, setConfirm] = useState<ConfirmAction | null>(null);
    const [progress, setProgress] = useState(0);

    const manage = useMutation({
        mutationFn: (action: AppAction) => appsBridge().manage(action, id),
        networkMode: 'always',
        onMutate: () => setProgress(0),
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const stop = useMutation({ mutationFn: () => appsBridge().manage('cancel', id), networkMode: 'always' });
    const pending = manage.isPending;
    const downloading = pending && (manage.variables === 'install' || manage.variables === 'update');
    const update = compatible && manifest && release && isUpdateAvailable(manifest.version, release.version);
    const connections = apps.connections.filter(connection => connection.appId === id);
    const size = release && new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(release.size / 1_000_000);
    const canManage = access?.workspace.write;
    const canCreate = access?.connection.create && access.data.read;

    useEffect(() => {
        if (!downloading) return;
        return appsBridge().onEvent(event => {
            if (event.type === 'progress' && event.appId === id && event.total > 0) setProgress(Math.min(100, Math.round((100 * event.received) / event.total)));
        });
    }, [downloading, id]);

    return (
        <Card className="gap-4 p-5" data-testid={`app-${id}`}>
            <div className="flex flex-wrap items-center gap-3">
                <div className="grid size-11 place-items-center rounded-xl bg-primary/10 text-primary">
                    {installed?.icon ? <DatabaseTypeIcon type={driver ?? name} icon={installed.icon} className="max-h-7 max-w-7" /> : <Box className="size-6" />}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate font-semibold">{name}</h2>
                        {installed && <Badge variant="secondary">{t(installed.enabled ? 'installed' : 'inactive')}</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {manifest?.publisher ?? release?.publisher} · v{version}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {downloading ? (
                        <Button variant="outline" size="sm" disabled={stop.isPending} onClick={() => stop.mutate()}>
                            {tc('Cancel')}
                        </Button>
                    ) : pending ? (
                        <DelayedLoader />
                    ) : !installed ? (
                        compatible &&
                        canManage && (
                            <Button
                                size="sm"
                                onClick={() =>
                                    manage.mutate('install', {
                                        onSuccess: () => {
                                            if (onPick && canCreate && driver) onPick(id);
                                        },
                                    })
                                }
                            >
                                <Download />
                                {t('install')}
                            </Button>
                        )
                    ) : (
                        <>
                            {update && canManage && (
                                <Button size="sm" variant="outline" onClick={() => setConfirm('update')}>
                                    {t('update')} · v{release.version}
                                </Button>
                            )}
                            {!installed.enabled && canManage ? (
                                <Button size="sm" onClick={() => manage.mutate('enable')}>
                                    {t('enable')}
                                </Button>
                            ) : installed.enabled && manifest?.driver && canCreate ? (
                                <Button size="sm" onClick={createConnection}>
                                    <Plus />
                                    {t('newConnection')}
                                </Button>
                            ) : null}
                            {canManage && (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="outline" size="icon-sm" aria-label={tc('More actions')}>
                                            <MoreHorizontal />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                        {installed.enabled && <DropdownMenuItem onSelect={() => setConfirm('disable')}>{t('disable')}</DropdownMenuItem>}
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
            </div>
            {release?.description && <p className="text-sm">{release.description}</p>}
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {driver && <Badge variant="outline">{driver}</Badge>}
                {release && (
                    <span>
                        {release.platform} · {release.arch} · {size}
                    </span>
                )}
            </p>
            {release?.screenshot && (
                <Image
                    src={release.screenshot}
                    width={960}
                    height={540}
                    referrerPolicy="no-referrer"
                    unoptimized
                    alt={t('preview', { name: release.name })}
                    className="h-auto max-h-80 w-full rounded-lg border object-contain"
                />
            )}
            {release?.changelog && (
                <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                        {t('changes')} · v{release.version}
                    </summary>
                    <p className="mt-2 whitespace-pre-wrap">{release.changelog}</p>
                </details>
            )}
            {!compatible && release && <p className="text-sm text-muted-foreground">{t('noBuild', { platform: apps.platform, arch: apps.arch })}</p>}
            {(!installed || update) && driver && (
                <div className="flex items-start gap-2 border-t pt-3 text-sm text-muted-foreground">
                    <ShieldAlert className="mt-0.5 size-4 shrink-0" />
                    {t('nativeWarning')}
                </div>
            )}
            {downloading && (
                <div className="flex items-center gap-3 text-xs tabular-nums">
                    <Progress value={progress} aria-label={t('install')} />
                    {progress}%
                </div>
            )}
            {manage.error && (
                <p className="text-sm text-destructive" role="alert">
                    {errorLabel(manage.error)}
                </p>
            )}
            {stop.error && downloading && (
                <p className="text-sm text-destructive" role="alert">
                    {errorLabel(stop.error)}
                </p>
            )}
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
                        <AlertDialogDescription>{t(confirm === 'uninstall' || confirm === 'disable' ? 'keepData' : 'closeSessions')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    {connections.length > 0 && (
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
                                if (confirm) manage.mutate(confirm);
                            }}
                        >
                            {confirm && t(confirm)}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </Card>
    );
}
