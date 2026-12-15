'use client';

import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { appDialogAtom } from '@/lib/apps/client';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';

import { ConnectionDialog } from './connection-dialog';
import { connectionOpenAtom, connectionStatusAtom } from '../states';
import { useConnections } from '../hooks/use-connections';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useOrganizationId, useOrganizationPermissions } from '../../components/organization-context';

const AppConnectionDialog = dynamic(() => import('@/components/app-center/app-connection-dialog').then(module => module.AppConnectionDialog));

export function ConnectionDialogRoot() {
    const organizationId = useOrganizationId();
    const [dialog, setDialog] = useAtom(appDialogAtom);
    useEffect(() => () => setDialog(null), [organizationId, setDialog]);
    const [open, setOpen] = useAtom(connectionOpenAtom);
    const status = useAtomValue(connectionStatusAtom);
    const [currentConnection, setCurrentConnection] = useAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const permissions = useOrganizationPermissions();
    const connectionsQuery = useConnections(undefined, Boolean(permissions?.workspace.read && permissions.connection.read));

    if (dialog) {
        return (
            <AppConnectionDialog
                dialog={dialog}
                onClose={saved => {
                    setDialog(null);
                    if (saved) setOpen(false);
                }}
            />
        );
    }

    return (
        <ConnectionDialog
            open={open}
            onOpenChange={(openState: boolean) => {
                if (!openState) {
                    setCurrentConnection(null);
                    setStatus('New');
                }
                setOpen(openState);
            }}
            mode={status === 'Edit' ? 'Edit' : 'Create'}
            connectionItem={currentConnection ?? null}
            onSuccess={() => connectionsQuery.refetch?.()}
        />
    );
}
