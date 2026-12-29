'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import { Box, Database, Edit2, EllipsisVertical, FolderOpen, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { getConnectionEnvironmentOption, getConnectionTagColorOption } from '@/app/(app)/[organization]/connections/constants';
import { DatabaseTypeIcon } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { connectionOpenAtom } from '@/app/(app)/[organization]/connections/states';
import { DataSourceCard } from '@/components/data-source/data-source-card';
import { useAppsClient } from '@/lib/apps/transport';
import { appsKey, useAppError, useOpenAppConnection } from '@/lib/apps/client';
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { InstalledApp, PluginConnection } from '@getdory/app-protocol';

export function AppConnectionCard({ connection, installed }: { connection: PluginConnection; installed?: InstalledApp }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const permissions = useOrganizationPermissions();
    const canDelete = permissions?.connection.delete && connection.canDelete !== false;
    const canUpdate = connection.canUpdate !== false && installed?.enabled && permissions?.connection.update && permissions.data.read;
    const open = useOpenAppConnection();
    const setDialog = useSetAtom(connectionOpenAtom);
    const edit = () => setDialog({ appId: connection.appId, connection });
    const driverName = installed?.manifest.type === 'datasource' ? installed.manifest.driver.name : connection.driverId;
    const [confirm, setConfirm] = useState(false);
    const errorLabel = useAppError();
    const client = useQueryClient();
    const bridge = useAppsClient();
    const remove = useMutation({
        mutationFn: () => bridge!.removeConnection(connection.id),
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const environment = getConnectionEnvironmentOption(connection.environment);
    const tag = getConnectionTagColorOption(connection.tags);
    const caption = installed?.enabled
        ? connection.available === false
            ? t('mountMissing')
            : driverName
        : t(installed ? 'requiresEnable' : 'requiresApp', { app: connection.appName });
    return (
        <DataSourceCard data-testid="connection-card" data-connection-id={connection.id}>
            <button
                type="button"
                className="grid cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-x-1 gap-y-1 text-left disabled:cursor-default"
                disabled={!permissions?.data.read || remove.isPending || (installed?.enabled && connection.available === false)}
                onClick={() => open(connection, installed)}
            >
                <Tooltip>
                    <TooltipTrigger render={<span className="flex size-9 items-center justify-center" />}>
                        <DatabaseTypeIcon type={driverName} icon={installed?.icon} />
                    </TooltipTrigger>
                    <TooltipContent>{driverName}</TooltipContent>
                </Tooltip>
                <span className="flex min-h-9 min-w-0 items-center gap-2">
                    <span className="truncate text-base font-medium" title={connection.name}>
                        {connection.name}
                    </span>
                    {tag && (
                        <span role="img" aria-label={tc(tag.translationKey)} title={tc(tag.translationKey)} className={`size-2.5 shrink-0 rounded-full ${tag.swatchClassName}`} />
                    )}
                    {environment && (
                        <Badge
                            variant="outline"
                            className={
                                environment.value === 'prod'
                                    ? 'shrink-0 border-red-500/30 bg-red-500/10 px-1.5 text-[10px] text-red-700 dark:text-red-300'
                                    : 'shrink-0 px-1.5 text-[10px]'
                            }
                        >
                            {tc(environment.translationKey)}
                        </Badge>
                    )}
                </span>
                <Box className="mx-auto size-3.5 text-muted-foreground" />
                <span className="min-h-6 truncate text-sm text-muted-foreground">{connection.appName}</span>
                <Database className="mx-auto size-3.5 text-muted-foreground" />
                <span className="min-h-6 text-sm text-muted-foreground">{caption}</span>
            </button>
            {remove.error && (
                <p role="alert" className="text-sm text-destructive">
                    {errorLabel(remove.error)}
                </p>
            )}
            <div className="-mb-0.5 mt-2 flex min-h-9 items-center justify-between">
                {canUpdate && (
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="size-9 text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                                    disabled={remove.isPending}
                                    onClick={edit}
                                    aria-label={tc('Edit')}
                                />
                            }
                        >
                            <Edit2 className="h-5 w-5" />
                        </TooltipTrigger>
                        <TooltipContent>{tc('Edit')}</TooltipContent>
                    </Tooltip>
                )}
                {(canUpdate || canDelete) && (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="ml-auto size-9 text-muted-foreground hover:bg-muted-foreground/10 hover:text-foreground"
                                    disabled={remove.isPending}
                                    aria-label={tc('More actions')}
                                />
                            }
                        >
                            <EllipsisVertical className="h-5 w-5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {canUpdate && (
                                <DropdownMenuItem onClick={edit}>
                                    {installed?.manifest.type === 'datasource' && installed.manifest.driver.fields[0].kind !== 'directory' ? (
                                        <>
                                            <Edit2 />
                                            {tc('Edit')}
                                        </>
                                    ) : (
                                        <>
                                            <FolderOpen />
                                            {t('reselect')}
                                        </>
                                    )}
                                </DropdownMenuItem>
                            )}
                            {canDelete && (
                                <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
                                    <Trash2 /> {t('remove')}
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
            <AlertDialog open={confirm} onOpenChange={setConfirm}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('remove')}</AlertDialogTitle>
                        <AlertDialogDescription>{t(connection.available !== undefined ? 'serverRemoveHint' : 'removeHint', { name: connection.name })}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{tc('Cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => remove.mutate()}>{t('remove')}</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </DataSourceCard>
    );
}
