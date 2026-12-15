'use client';

import { useEffect } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';

import { ConnectionDialog } from './connection-dialog';
import { connectionOpenAtom, connectionStatusAtom } from '../states';
import { useConnections } from '../hooks/use-connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useOrganizationId, useOrganizationPermissions } from '../../components/organization-context';

export function ConnectionDialogRoot() {
    const organizationId = useOrganizationId();
    const [open, setOpen] = useAtom(connectionOpenAtom);
    useEffect(() => () => setOpen(false), [organizationId, setOpen]);
    const status = useAtomValue(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const permissions = useOrganizationPermissions();
    const connectionsQuery = useConnections(undefined, Boolean(permissions?.workspace.read && permissions.connection.read));

    if (!open) return null;
    const appRequest = typeof open === 'object' ? open : undefined;

    return (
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
        />
    );
}
