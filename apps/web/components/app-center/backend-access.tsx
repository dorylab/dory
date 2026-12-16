'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { AppsClient } from '@getdory/app-protocol';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useAppError } from '@/lib/apps/client';
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { Button } from '@/registry/new-york-v4/ui/button';

export type BackendTarget = { appId: string; connectionId: string; client: AppsClient };
type Status = {
    policy: { revision: string | null; enabled: boolean; needsApproval: boolean; methods: string[] } | null;
    admin: boolean;
    platformAdmin: boolean;
    canEdit: boolean;
    services: { service: string; origin: string | null; configured: boolean; granted: boolean; approved: boolean; bindingId: string | null }[];
    activity: { createdAt: string; method: string; code: string; durationMs: number; bytes: number; target: string | null }[];
    usage: { personal: number; shared: number };
};
export function useBackendSettings({ appId, connectionId, client }: BackendTarget) {
    const cache = useQueryClient();
    const { data: access } = useCurrentOrganizationAccess();
    const queryKey = ['app-backend', access?.organizationId, access?.userId, appId, connectionId];
    const status = useQuery({
        queryKey,
        enabled: Boolean(access && client.backendManage && connectionId),
        queryFn: () => client.backendManage!(appId, connectionId, { action: 'status' }) as Promise<Status>,
        retry: false,
        networkMode: 'always',
        gcTime: 0,
    });
    // Avoid putting credentials into TanStack mutation variables, query
    // keys, devtools or offline mutation queues.
    const pending = useRef<string | undefined>(undefined);
    const mutation = useMutation({
        mutationFn: async (input: Record<string, unknown>) => {
            const secret = pending.current;
            pending.current = undefined;
            return (await client.backendManage!(appId, connectionId, secret ? { ...input, secret } : input)) as Status;
        },
        retry: false,
        networkMode: 'always',
        gcTime: 0,
        onSuccess: result => cache.setQueryData(queryKey, result),
        onError: () => void cache.invalidateQueries({ queryKey }),
    });
    const apply = (input: Record<string, unknown>, secret?: string) => {
        pending.current = secret;
        return mutation.mutateAsync(input);
    };
    return { status, mutation, apply };
}

// This consent prompt lives outside the sandbox, above the application's
// iframe. It never passes the service origin or binding ID to the App.
export function BackendAccess({ appId, connectionId, client, onGranted, connectionName }: BackendTarget & { onGranted: () => void; connectionName?: string }) {
    const t = useTranslations('AppBackend');
    const tc = useTranslations('Connections');
    const { status, mutation, apply } = useBackendSettings({ appId, connectionId, client });
    const [dismissed, dismiss] = useState(false);
    const error = useAppError();
    if (!status.isSuccess || status.isFetching || dismissed) return null;
    const service = status.data.services.find(s => s.granted && !s.approved);
    if (!service) return null;
    return (
        <AlertDialog
            open
            onOpenChange={value => {
                if (!value) dismiss(true);
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('consentTitle', { app: appId })}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t('consentBody', { connection: connectionName ?? connectionId, service: service.service, origin: service.origin ?? '' })}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {mutation.error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error(mutation.error)}
                    </p>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel>{tc('Cancel')}</AlertDialogCancel>
                    <Button
                        disabled={mutation.isPending}
                        onClick={() => void apply({ action: 'approve', service: service.service, bindingId: service.bindingId }).then(onGranted, () => {})}
                    >
                        {t('allow')}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
