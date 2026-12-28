'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';

import { ConnectionDialog } from './connection-dialog';
import { ConnectionImportDialog } from './connection-import/dialog';
import { connectionOpenAtom, connectionStatusAtom } from '../states';
import { useConnections } from '../hooks/use-connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useOrganizationId, useOrganizationPermissions } from '../../components/organization-context';

const subscribeDesktop = () => () => {};
const getImportBridge = () => (isDesktopRuntime() ? window.electron?.connectionImport : undefined);

export function ConnectionDialogRoot() {
    const organizationId = useOrganizationId();
    const bridge = useSyncExternalStore(subscribeDesktop, getImportBridge, () => undefined);
    const [importOpen, setImportOpen] = useState(false);
    const [open, setOpen] = useAtom(connectionOpenAtom);
    useEffect(
        () => () => {
            setOpen(false);
            setImportOpen(false);
        },
        [organizationId, setOpen],
    );
    const status = useAtomValue(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const permissions = useOrganizationPermissions();
    const connectionsQuery = useConnections(undefined, Boolean(permissions?.workspace.read && permissions.connection.read));

    const canImport = Boolean(bridge && permissions?.connection.create);
    if (!open && !(importOpen && canImport && bridge)) return null;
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
