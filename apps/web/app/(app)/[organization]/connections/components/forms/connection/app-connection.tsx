import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useWatch, type FieldValues, type UseFormReturn } from 'react-hook-form';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { appsBridge, appsKey, useAppError, useApps, useOpenAppConnection } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import type { DirectorySelection, SaveConnection } from '@dory/app-protocol';
import type { AppConnectionRequest } from '../../../states';
import RequiredMark from '../../require-mark';

// Keep desktop directory handles out of the built-in connection schema and HTTP payloads.
export function useAppConnectionForm(form: UseFormReturn<FieldValues>, request?: AppConnectionRequest) {
    const [appId, setAppId] = useState(request?.appId);
    const [selection, setSelection] = useState<DirectorySelection>();
    const name: string = useWatch({ control: form.control, name: 'connection.name' }) ?? '';
    const t = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const permissions = useOrganizationPermissions();
    const connection = request?.connection;
    const allowed = permissions?.data.read && (connection ? permissions.connection.update : permissions.connection.create);
    const client = useQueryClient();
    const apps = useApps();
    const installed = apps.data?.installed.find(app => app.manifest.id === appId);
    const driver = installed?.manifest.driver;
    const openConnection = useOpenAppConnection();
    const test = useMutation({
        mutationFn: ({ appId, handle }: Pick<SaveConnection, 'appId' | 'handle'>) => appsBridge().testConnection(appId, handle),
        networkMode: 'always',
    });
    const save = useMutation({
        mutationFn: (input: SaveConnection) => appsBridge().saveConnection(input),
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const choose = useMutation({
        mutationFn: () => appsBridge().chooseDirectory(),
        networkMode: 'always',
    });
    const busy = choose.isPending || test.isPending || save.isPending;
    const error = choose.error ?? test.error ?? save.error;
    const available = allowed && apps.isSuccess && installed?.enabled && driver;
    const ready = Boolean(available && !busy && selection);
    const validName = name.trim().length > 0 && name.trim().length <= 120;

    function select(id?: string) {
        if (busy || connection || appId === id) return;
        test.reset();
        save.reset();
        choose.reset();
        setSelection(undefined);
        form.clearErrors();
        setAppId(id);
    }

    return {
        appId,
        select,
        installed,
        apps: apps.data?.installed ?? [],
        loading: apps.isLoading,
        unavailable: available ? null : apps.error ? errorLabel(apps.error) : t(!allowed ? 'denied' : !installed ? 'missing' : !driver ? 'incompatible' : 'disabled'),
        error: error ? errorLabel(error) : null,
        busy,
        editing: Boolean(connection),
        testing: test.isPending,
        saving: save.isPending,
        tested: test.isSuccess,
        canTest: ready,
        canSave: ready && validName,
        selection,
        choose() {
            if (!available || busy) return;
            choose.mutate(undefined, {
                onSuccess: directory => {
                    if (!directory) return;
                    test.reset();
                    save.reset();
                    setSelection(directory);
                    if (!form.getValues('connection.name')?.trim()) form.setValue('connection.name', directory.label.slice(0, 120), { shouldDirty: true });
                },
            });
        },
        test() {
            if (!ready || !appId || !selection) return;
            save.reset();
            test.mutate({ appId, handle: selection.handle });
        },
        save(onSaved: () => void) {
            if (!ready || !appId || !selection || !validName) return;
            save.mutate(
                { appId, id: connection?.id, handle: selection.handle, name: name.trim() },
                {
                    onSuccess: record => {
                        onSaved();
                        openConnection(record, installed);
                    },
                },
            );
        },
    };
}

export type AppConnectionForm = ReturnType<typeof useAppConnectionForm>;

export function AppConnectionFields({ app }: { app: AppConnectionForm }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const manifest = app.installed?.manifest;
    if (app.loading) return <DelayedLoader />;
    if (app.unavailable)
        return (
            <p role="alert" className="text-sm text-destructive">
                {app.unavailable}
            </p>
        );
    return (
        <>
            {manifest?.driver?.fields.map(field => (
                <div key={field.key} className="space-y-2">
                    <Label htmlFor="app-directory-label">
                        {t(field.kind)}
                        {field.required && <RequiredMark />}
                    </Label>
                    <div className="flex gap-2">
                        <Input
                            id="app-directory-label"
                            readOnly
                            value={app.selection?.label ?? ''}
                            placeholder={t(app.editing ? 'reselect' : 'chooseDirectory')}
                            aria-describedby="app-directory-hint"
                        />
                        <Button type="button" variant="outline" id="app-connection-directory" disabled={app.busy} onClick={app.choose}>
                            {tc('ConnectionContent.Choose')}
                        </Button>
                    </div>
                    <p id="app-directory-hint" className="text-xs text-muted-foreground">
                        {t('existingOnly')}
                    </p>
                </div>
            ))}
            {app.error ? (
                <p role="alert" className="text-sm text-destructive">
                    {app.error}
                </p>
            ) : app.tested && manifest ? (
                <p role="status" className="text-sm">
                    {tc('Connection test success', { version: manifest.version })}
                </p>
            ) : null}
        </>
    );
}
