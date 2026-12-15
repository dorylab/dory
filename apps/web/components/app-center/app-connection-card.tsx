'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import { Blocks, Box, Database, EllipsisVertical, FolderOpen, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DataSourceCard } from '@/components/data-source/data-source-card';
import { appDialogAtom, appsBridge, appsKey, useAppError, useOpenAppConnection } from '@/lib/apps/client';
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
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import type { InstalledApp, PluginConnection } from '@dory/app-protocol';

export function AppConnectionCard({ connection, installed }: { connection: PluginConnection; installed?: InstalledApp }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const permissions = useOrganizationPermissions();
    const canUpdate = installed?.enabled && permissions?.connection.update && permissions.data.read;
    const open = useOpenAppConnection();
    const setDialog = useSetAtom(appDialogAtom);
    const [confirm, setConfirm] = useState(false);
    const errorLabel = useAppError();
    const client = useQueryClient();
    const remove = useMutation({
        mutationFn: () => appsBridge().removeConnection(connection.id),
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const caption = installed?.enabled ? (installed.manifest.driver?.name ?? connection.driverId) : t(installed ? 'requiresEnable' : 'requiresApp', { app: connection.appName });
    return (
        <DataSourceCard data-testid="connection-card" data-connection-id={connection.id}>
            <button
                type="button"
                className="grid flex-1 cursor-pointer grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-1 text-left disabled:cursor-default"
                disabled={!permissions?.data.read || remove.isPending}
                onClick={() => open(connection, installed)}
            >
                <Blocks className="mx-auto size-5" />
                <span className="min-h-9 truncate py-1.5 font-medium" title={connection.name}>
                    {connection.name}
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
            <div className="mt-2 flex min-h-9 items-center justify-end">
                {(canUpdate || permissions?.connection.delete) && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" disabled={remove.isPending} aria-label={tc('More actions')}>
                                <EllipsisVertical />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {canUpdate && (
                                <DropdownMenuItem onSelect={() => setDialog({ kind: 'connection', appId: connection.appId, connection })}>
                                    <FolderOpen /> {t('reselect')}
                                </DropdownMenuItem>
                            )}
                            {permissions?.connection.delete && (
                                <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(true)}>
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
                        <AlertDialogDescription>{t('removeHint', { name: connection.name })}</AlertDialogDescription>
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
