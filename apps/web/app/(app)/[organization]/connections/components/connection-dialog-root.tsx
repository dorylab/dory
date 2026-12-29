'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';

import { useQueryClient } from '@tanstack/react-query';
import type { OpenedFile } from '@dory/shared/types/local-files';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { LocalFilesDialog } from './local-files-dialog';
import { useConnectConnection } from '../hooks/use-connect-connection';
import { ConnectionDialog } from './connection-dialog';
import { ConnectionImportDialog } from './connection-import/dialog';
import { connectionOpenAtom, connectionStatusAtom, localFilesDialogAtom } from '../states';
import { useConnections } from '../hooks/use-connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useOrganizationId, useOrganizationPermissions } from '../../components/organization-context';

const subscribeDesktop = () => () => {};
const getImportBridge = () => (isDesktopRuntime() ? window.electron?.connectionImport : undefined);

export function ConnectionDialogRoot() {
    const organizationId = useOrganizationId();
    const bridge = useSyncExternalStore(subscribeDesktop, getImportBridge, () => undefined);
    const [importOpen, setImportOpen] = useState(false);
    const [files, setFiles] = useAtom(localFilesDialogAtom);
    const [open, setOpen] = useAtom(connectionOpenAtom);
    useEffect(
        () => () => {
            setOpen(false);
            setImportOpen(false);
            setFiles(null);
        },
        [organizationId, setOpen, setFiles],
    );
    const status = useAtomValue(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const permissions = useOrganizationPermissions();
    const connectionsQuery = useConnections(undefined, Boolean(permissions?.workspace.read && permissions.connection.read));

    const t = useTranslations('Connections');
    const connectMutation = useConnectConnection();
    const queryClient = useQueryClient();
    async function onFileSaved(connectionId?: string, preview?: OpenedFile) {
        await queryClient.invalidateQueries({ queryKey: ['organization-access'] });
        const result = await connectionsQuery.refetch();
        if (!connectionId) return;
        const payload = result.data?.find(item => item.connection.id === connectionId);
        if (!payload || result.isError) {
            toast.error(t('Files.Retry'));
            return;
        }
        connectMutation.mutate({ payload, navigateToConsole: true, preview });
    }

    const canImport = Boolean(bridge && permissions?.connection.create);
    if (!open && !files && !(importOpen && canImport && bridge)) return null;
    const appRequest = typeof open === 'object' ? open : undefined;

    return (
        <>
            {open && (
                <ConnectionDialog
                    open
                    appRequest={appRequest}
                    onOpenChange={(openState: boolean) => {
                        if (!openState) {
                            setCurrentConnection(null);
                            setStatus('New');
                        }
                        setOpen(openState);
                    }}
                    mode={!appRequest && status === 'Edit' ? 'Edit' : 'Create'}
                    connectionItem={appRequest ? null : (currentConnection ?? null)}
                    onSuccess={() => connectionsQuery.refetch?.()}
                    onFileSaved={onFileSaved}
                    onImport={
                        canImport && !connectionsQuery.isLoading && !connectionsQuery.isError
                            ? () => {
                                  setOpen(false);
                                  setImportOpen(true);
                              }
                            : undefined
                    }
                />
            )}
            {files && (
                <LocalFilesDialog
                    open
                    mode="edit"
                    connectionItem={files}
                    onOpenChange={next => {
                        if (!next) setFiles(null);
                    }}
                    onSuccess={onFileSaved}
                />
            )}
            {importOpen && canImport && bridge && (
                <ConnectionImportDialog
                    key={organizationId}
                    bridge={bridge}
                    existing={connectionsQuery.data ?? []}
                    onClose={() => setImportOpen(false)}
                    onEdit={item => {
                        setCurrentConnection(item);
                        setStatus('Edit');
                        setOpen(true);
                    }}
                />
            )}
        </>
    );
}
