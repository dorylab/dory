'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FolderOpen } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { appsBridge, appsKey, useAppError, useApps, useOpenAppConnection, type AppDialog } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import type { DirectorySelection } from '@dory/app-protocol';
import { AppPicker } from './app-center';

type Props = { dialog: AppDialog; onClose: (saved: boolean) => void };

export function AppConnectionDialog({ dialog, onClose }: Props) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    if (dialog.kind === 'catalog') {
        return (
            <Dialog
                open
                onOpenChange={open => {
                    if (!open) onClose(false);
                }}
            >
                <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-3xl" closeLabel={tc('Cancel')}>
                    <DialogHeader>
                        <DialogTitle>{t('title')}</DialogTitle>
                        <DialogDescription>{t('subtitle')}</DialogDescription>
                    </DialogHeader>
                    <AppPicker />
                </DialogContent>
            </Dialog>
        );
    }
    return <ConnectionForm key={dialog.appId} dialog={dialog} onClose={onClose} />;
}

function ConnectionForm({ dialog, onClose }: { dialog: Extract<AppDialog, { kind: 'connection' }>; onClose: Props['onClose'] }) {
    const { appId, connection } = dialog;
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const errorLabel = useAppError();
    const permissions = useOrganizationPermissions();
    const allowed = permissions?.data.read && (connection ? permissions.connection.update : permissions.connection.create);
    const client = useQueryClient();
    const apps = useApps();
    const installed = apps.data?.installed.find(app => app.manifest.id === appId);
    const driver = installed?.manifest.driver;
    const openConnection = useOpenAppConnection();
    const [name, setName] = useState(connection?.name ?? dialog.name ?? '');
    const [selection, setSelection] = useState<DirectorySelection | null>(null);
    const test = useMutation({
        mutationFn: (handle: string) => appsBridge().testConnection(appId, handle),
        networkMode: 'always',
    });
    const save = useMutation({
        mutationFn: (handle: string) => appsBridge().saveConnection({ appId, id: connection?.id, handle, name: name.trim() }),
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const choose = useMutation({
        mutationFn: () => appsBridge().chooseDirectory(),
        networkMode: 'always',
        onSuccess: directory => {
            if (!directory) return;
            test.reset();
            save.reset();
            setSelection(directory);
            setName(current => (current.trim() ? current : directory.label.slice(0, 120)));
        },
    });
    const busy = choose.isPending || test.isPending || save.isPending;
    const error = choose.error ?? test.error ?? save.error;
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !save.isPending) onClose(false);
            }}
        >
            <DialogContent closeLabel={tc('Cancel')} showCloseButton={!save.isPending}>
                <DialogHeader>
                    <DialogTitle>
                        {connection ? t('reselect') : t('newConnection')} · {driver?.name ?? connection?.appName ?? appId}
                    </DialogTitle>
                    <DialogDescription>{t('existingOnly')}</DialogDescription>
                </DialogHeader>
                {apps.isLoading ? (
                    <DelayedLoader />
                ) : !allowed || apps.error || !installed?.enabled || !driver ? (
                    <p role="alert" className="text-sm text-destructive">
                        {apps.error ? errorLabel(apps.error) : t(!allowed ? 'denied' : !installed ? 'missing' : !driver ? 'incompatible' : 'disabled')}
                    </p>
                ) : (
                    <form
                        className="space-y-5"
                        onSubmit={event => {
                            event.preventDefault();
                            if (!selection || busy || !name.trim()) return;
                            save.mutate(selection.handle, {
                                onSuccess: record => {
                                    onClose(true);
                                    openConnection(record, installed);
                                },
                            });
                        }}
                    >
                        <div className="space-y-2">
                            <Label htmlFor="app-connection-name">{tc('Connection name')}</Label>
                            <Input id="app-connection-name" value={name} onChange={event => setName(event.target.value)} disabled={busy} required maxLength={120} />
                        </div>
                        {driver.fields.map(field => (
                            <div key={field.key} className="space-y-2">
                                <Label htmlFor="app-connection-directory">{t(field.kind)}</Label>
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="w-full justify-start"
                                    id="app-connection-directory"
                                    disabled={busy}
                                    onClick={() => choose.mutate()}
                                >
                                    <FolderOpen />
                                    <span className="truncate">{selection?.label ?? t('chooseDirectory')}</span>
                                </Button>
                            </div>
                        ))}
                        {error ? (
                            <p role="alert" className="text-sm text-destructive">
                                {errorLabel(error)}
                            </p>
                        ) : (
                            test.isSuccess && (
                                <p role="status" className="text-sm">
                                    {tc('Connection test success', { version: installed.manifest.version })}
                                </p>
                            )
                        )}
                        <DialogFooter>
                            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => onClose(false)}>
                                {tc('Cancel')}
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy || !selection}
                                onClick={() => {
                                    if (!selection) return;
                                    save.reset();
                                    test.mutate(selection.handle);
                                }}
                            >
                                {tc(test.isPending ? 'Testing Connection' : 'Test')}
                            </Button>
                            <Button type="submit" disabled={busy || !selection || !name.trim()}>
                                {save.isPending ? tc('Saving') : t('saveOpen')}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
