'use client';

import { useEffect } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';

import { useQueryClient } from '@tanstack/react-query';
import type { OpenedFile } from '@dory/shared/types/local-files';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { LocalFilesDialog } from './local-files-dialog';
import { useConnectConnection } from '../hooks/use-connect-connection';
import { ConnectionDialog } from './connection-dialog';
import { ConnectionImportDialog } from './connection-import/dialog';
import { connectionImportAtom, connectionOpenAtom, connectionStatusAtom, localFilesDialogAtom } from '../states';
import { useConnections } from '../hooks/use-connections';
import { useConnectionImportBridge } from '../hooks/use-connection-import-bridge';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useOrganizationId, useOrganizationPermissions } from '../../components/organization-context';

export function ConnectionDialogRoot() {
    const organizationId = useOrganizationId();
    const bridge = useConnectionImportBridge();
    const [importOpen, setImportOpen] = useAtom(connectionImportAtom);
    const [files, setFiles] = useAtom(localFilesDialogAtom);
    const [open, setOpen] = useAtom(connectionOpenAtom);
    useEffect(
        () => () => {
            setOpen(false);
            setImportOpen(null);
            setFiles(null);
        },
        [organizationId, setOpen, setFiles, setImportOpen],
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
                    fromUrl={open === 'url'}
                    mode={open === true && status === 'Edit' ? 'Edit' : 'Create'}
                    connectionItem={open === true ? (currentConnection ?? null) : null}
                    onSuccess={() => connectionsQuery.refetch?.()}
                    onFileSaved={onFileSaved}
                    onImport={
                        canImport && !connectionsQuery.isLoading && !connectionsQuery.isError
                            ? () => {
                                  setOpen(false);
                                  setImportOpen('apps');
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
                    project={importOpen === 'apps' ? undefined : importOpen}
                    existing={connectionsQuery.data ?? []}
                    onClose={() => setImportOpen(null)}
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
