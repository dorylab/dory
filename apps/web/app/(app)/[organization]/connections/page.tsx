'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useAppCatalogResources } from '@/components/app-center/use-app-catalog';
import { useServerApps } from '@/lib/apps/transport';
import { AppConnectionCard } from '@/components/app-center/app-connection-card';
import { useApps, useAppError } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { ConnectionImportMenu } from './components/connection-import/menu';
import { ConnectionsEmptyState } from './components/empty-state';

import ConnectionList from './components/connection-list';
import { ConnectionFilters } from './components/filters';
import { matchesConnectionMetadata } from './constants';
import { ConnectionSearch } from './components/search';

import {
    localFilesDialogAtom,
    connectionDeleteAtom,
    connectionEnvironmentFilterAtom,
    connectionLoadingAtom,
    connectionOpenAtom,
    connectionSearchQueryAtom,
    connectionStatusAtom,
    connectionTagFilterAtom,
    searchResultAtom,
} from './states';
import { useConnectConnection } from './hooks/use-connect-connection';
import { useConnections, useDeleteConnection, useDuplicateConnection } from './hooks/use-connections';
import { DeleteDialog } from './components/delete-dialog';

import type { ConnectionListItem } from '@dory/shared/types/connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';

export default function ConnectionsPage() {
    const t = useTranslations('Connections');
    const setFileDialog = useSetAtom(localFilesDialogAtom);
    const connectLoadings = useAtomValue(connectionLoadingAtom);
    const setOpen = useSetAtom(connectionOpenAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const [deleteOpen, setDeleteOpen] = useAtom(connectionDeleteAtom);

    const items = useAtomValue(searchResultAtom);
    const deleteConnectionMutation = useDeleteConnection();
    const [duplicateSource, setDuplicateSource] = useState<ConnectionListItem['connection'] | null>(null);
    const [copyDatabase, setCopyDatabase] = useState(false);
    const duplicateConnectionMutation = useDuplicateConnection({ onSuccess: () => setDuplicateSource(null) });
    const connectMutation = useConnectConnection();
    const searchQuery = useAtomValue(connectionSearchQueryAtom);
    const environmentFilters = useAtomValue(connectionEnvironmentFilterAtom);
    const tagFilters = useAtomValue(connectionTagFilterAtom);

    const connectionsRes = useConnections();
    const apps = useApps();
    const serverApps = useServerApps();
    useAppCatalogResources(apps, Boolean(serverApps));
    const appsT = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const isLoading = connectionsRes.isLoading || apps.isLoading;

    const connectionItems = items ?? [];
    const trimmedSearchQuery = searchQuery.trim();
    const appConnections = apps.data?.connections ?? [];
    const hasConnections = Boolean(connectionsRes.data?.length || appConnections.length);
    const filtersActive = environmentFilters.length > 0 || tagFilters.length > 0;
    const searchActive = trimmedSearchQuery.length > 0 || filtersActive;
    const matchingApps = appConnections.filter(
        connection =>
            matchesConnectionMetadata(connection, environmentFilters, tagFilters) &&
            [connection.name, connection.appName, connection.driverId, connection.environment, connection.tags].some(value =>
                value?.toLowerCase().includes(trimmedSearchQuery.toLowerCase()),
            ),
    );
    const hasMatches = connectionItems.length > 0 || matchingApps.length > 0;
    const showSearchEmpty = searchActive && hasConnections && !hasMatches;
    const showEmptyState = !isLoading && !hasMatches;
    const handleNewConnection = () => {
        setStatus('New');
        setCurrentConnection(null);
        setOpen(true);
    };

    const isLocalFilesConnection = (connectionItem: ConnectionListItem) => {
        const connection = connectionItem.connection;
        if (connection.type !== 'duckdb') return false;
        try {
            const options = JSON.parse(connection.options || '{}') as Record<string, unknown>;
            return options.managedBy === 'local-files' && options.mode === 'localFilesDataset';
        } catch {
            return false;
        }
    };

    function onConnect(payload: ConnectionListItem, navigateToConsole?: boolean) {
        connectMutation.mutate({ payload, navigateToConsole });
    }

    function onEdit(connectionItem: ConnectionListItem) {
        if (isLocalFilesConnection(connectionItem)) {
            setFileDialog(connectionItem);
            return;
        }
        setStatus('Edit');
        setCurrentConnection(connectionItem);
        setOpen(true);
    }

    function onDelete(connection: ConnectionListItem) {
        setCurrentConnection(connection);
        setDeleteOpen(true);
    }

    function onDuplicate(connection: ConnectionListItem) {
        const targetId = connection.connection.id;
        if (!targetId) {
            toast.error(t('Missing connection id'));
            return;
        }
        if (connection.connection.type === 'duckdb' && connection.connection.path) {
            setCopyDatabase(false);
            setDuplicateSource(connection.connection);
            return;
        }
        duplicateConnectionMutation.mutate({ id: targetId });
    }

    return (
        <div className="bg-n8 h-screen overflow-auto">
            <div className="container mx-auto px-12 pt-8 pb-12 lg:px-12 lg:pb-12 xl:px-8 xl:pb-8 2xl:px-4 2xl:pb-4">
                <header className="mb-6">
                    <h1 className="mb-2 text-2xl font-bold">{t('title')}</h1>
                    {/* <p className="text-sm text-muted-eground">{t('description')}</p> */}
                </header>

                <div className="relative mb-6 flex flex-col items-start justify-between gap-4 xl:flex-row xl:items-center">
                    <div className="flex w-full flex-col gap-3 sm:max-w-[520px] sm:flex-row sm:items-center">
                        <ConnectionSearch />
                        <ConnectionFilters />
                    </div>
                    {!showEmptyState && (
                        <div className="flex flex-wrap gap-2">
                            <ConnectionImportMenu disabled={isLoading || connectionsRes.isError} />
                            <Button className="cursor-pointer" disabled={isLoading} onClick={handleNewConnection} data-testid="add-connection">
                                {t('Add Connection')}
                            </Button>
                        </div>
                    )}
                </div>

                {apps.error && (
                    <div role="alert" className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
                        {errorLabel(apps.error)}
                        <Button size="sm" variant="outline" disabled={apps.isFetching} onClick={() => void apps.refetch()}>
                            {appsT('retry')}
                        </Button>
                    </div>
                )}
                {hasMatches ? (
                    <ConnectionList
                        items={connectionItems}
                        connectLoadings={connectLoadings}
                        onConnect={onConnect}
                        onEdit={onEdit}
                        onDuplicateRequest={onDuplicate}
                        onDeleteRequest={onDelete}
                    >
                        {matchingApps.map(connection => (
                            <AppConnectionCard key={connection.id} connection={connection} installed={apps.data?.installed.find(app => app.manifest.id === connection.appId)} />
                        ))}
                    </ConnectionList>
                ) : (
                    showEmptyState && (
                        <ConnectionsEmptyState
                            importDisabled={connectionsRes.isError}
                            searchQuery={searchQuery}
                            showSearchEmpty={showSearchEmpty}
                            onAddConnection={handleNewConnection}
                        />
                    )
                )}
            </div>

            <Dialog open={Boolean(duplicateSource)} onOpenChange={open => !open && !duplicateConnectionMutation.isPending && setDuplicateSource(null)}>
                <DialogContent showCloseButton={!duplicateConnectionMutation.isPending}>
                    <DialogHeader>
                        <DialogTitle className="wrap-anywhere">{t('DuplicateDuckDb', { name: duplicateSource?.name ?? '' })}</DialogTitle>
                        <DialogDescription>{t(copyDatabase ? 'CopyFileHint' : 'CopySettingsHint')}</DialogDescription>
                    </DialogHeader>
                    <Select value={copyDatabase ? 'file' : 'settings'} onValueChange={value => setCopyDatabase(value === 'file')} disabled={duplicateConnectionMutation.isPending}>
                        <SelectTrigger className="w-full" aria-label={t('CopyMode')}>
                            <SelectValue>{t(copyDatabase ? 'CopyFile' : 'CopySettings')}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="settings">{t('CopySettings')}</SelectItem>
                            <SelectItem value="file">{t('CopyFile')}</SelectItem>
                        </SelectContent>
                    </Select>
                    <DialogFooter>
                        <Button variant="outline" disabled={duplicateConnectionMutation.isPending} onClick={() => setDuplicateSource(null)}>
                            {t('Cancel')}
                        </Button>
                        <Button
                            disabled={duplicateConnectionMutation.isPending || !duplicateSource}
                            onClick={() => duplicateSource && duplicateConnectionMutation.mutate({ id: duplicateSource.id, copyDatabase })}
                        >
                            {t(duplicateConnectionMutation.isPending ? 'Copying' : 'Duplicate')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <DeleteDialog
                open={deleteOpen}
                onCancel={() => setDeleteOpen(false)}
                onConfirm={() => {
                    setDeleteOpen(false);
                    const current = currentConnection;
                    const targetId = current?.connection?.id;
                    if (!targetId) {
                        toast.error(t('Missing connection id'));
                        return;
                    }
                    deleteConnectionMutation.mutateAsync(current.connection.id!);

                    // deleteConnection(targetId)
                    //   .then(() => connectionsRes.refetch?.())

                    setCurrentConnection(null);
                }}
            />
        </div>
    );
}
