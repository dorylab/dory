'use client';

import { useState, useSyncExternalStore } from 'react';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { Import } from 'lucide-react';
import { useOrganizationId, useOrganizationPermissions } from '../components/organization-context';
import { ConnectionImportDialog } from './components/connection-import/dialog';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useAppCatalogResources } from '@/components/app-center/use-app-catalog';
import { useServerApps } from '@/lib/apps/transport';
import { AppConnectionCard } from '@/components/app-center/app-connection-card';
import { useApps, useAppError } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { ConnectionsEmptyState } from './components/empty-state';

import ConnectionList from './components/connection-list';
import { ConnectionFilters } from './components/filters';
import { matchesConnectionMetadata } from './constants';
import { ConnectionSearch } from './components/search';

import {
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
import { LocalFilesDialog } from './components/local-files-dialog';

import type { ConnectionListItem } from '@dory/shared/types/connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';

const subscribeDesktop = () => () => {};
const getImportBridge = () => (isDesktopRuntime() ? window.electron?.connectionImport : undefined);

export default function ConnectionsPage() {
    const t = useTranslations('Connections');
    const bridge = useSyncExternalStore(subscribeDesktop, getImportBridge, () => undefined);
    const permissions = useOrganizationPermissions();
    const organizationId = useOrganizationId();
    const [importOpen, setImportOpen] = useState(false);
    const [localFilesOpen, setLocalFilesOpen] = useState(false);
    const [localFilesMode, setLocalFilesMode] = useState<'create' | 'edit'>('create');
    const [localFilesConnection, setLocalFilesConnection] = useState<ConnectionListItem | null>(null);

    const connectLoadings = useAtomValue(connectionLoadingAtom);
    const setOpen = useSetAtom(connectionOpenAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const [deleteOpen, setDeleteOpen] = useAtom(connectionDeleteAtom);

    const items = useAtomValue(searchResultAtom);
    const deleteConnectionMutation = useDeleteConnection();
    const duplicateConnectionMutation = useDuplicateConnection();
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
    const importButton = bridge && permissions?.connection.create && (
        <Button variant="outline" disabled={isLoading || connectionsRes.isError} onClick={() => setImportOpen(true)} data-testid="import-connections">
            <Import className="size-4" />
            {t('Import.sources')}
        </Button>
    );
    const handleNewConnection = () => {
        setStatus('New');
        setCurrentConnection(null);
        setOpen(true);
    };

    const openLocalFilesCreate = () => {
        setLocalFilesMode('create');
        setLocalFilesConnection(null);
        setLocalFilesOpen(true);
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
            setLocalFilesMode('edit');
            setLocalFilesConnection(connectionItem);
            setLocalFilesOpen(true);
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
        duplicateConnectionMutation.mutate(targetId);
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
                            {importButton}
                            <Button className="cursor-pointer" variant="secondary" disabled={isLoading} onClick={openLocalFilesCreate}>
                                {t('Empty.openFiles')}
                            </Button>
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
                            searchQuery={searchQuery}
                            showSearchEmpty={showSearchEmpty}
                            importButton={importButton}
                            onAddConnection={handleNewConnection}
                            onAddLocalFiles={openLocalFilesCreate}
                        />
                    )
                )}
            </div>

            {importOpen && bridge && permissions?.connection.create && (
                <ConnectionImportDialog key={organizationId} bridge={bridge} existing={connectionsRes.data ?? []} onClose={() => setImportOpen(false)} onEdit={onEdit} />
            )}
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
            <LocalFilesDialog
                open={localFilesOpen}
                mode={localFilesMode}
                connectionItem={localFilesConnection}
                onOpenChange={openState => {
                    if (!openState) {
                        setLocalFilesMode('create');
                        setLocalFilesConnection(null);
                    }
                    setLocalFilesOpen(openState);
                }}
                onSuccess={() => connectionsRes.refetch?.()}
            />
        </div>
    );
}
