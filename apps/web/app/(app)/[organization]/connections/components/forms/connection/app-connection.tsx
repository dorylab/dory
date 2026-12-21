import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { remoteDraft, type RemoteDraft, remoteFieldsOf, type RemoteNetwork, type RemoteValues, type DirectorySelection, type SaveConnection } from '@getdory/app-protocol';
import { useTranslations } from 'next-intl';
import { useWatch, type FieldValues, type UseFormReturn } from 'react-hook-form';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { RemoteFields } from '@/components/app-center/remote-fields';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useAppsClient, useServerApps } from '@/lib/apps/transport';
import { appsKey, useAppError, useApps, useOpenAppConnection } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectValue, SelectTrigger } from '@/registry/new-york-v4/ui/select';
import { Label } from '@/registry/new-york-v4/ui/label';
import { normalizeConnectionEnvironmentValue, normalizeConnectionTagColorValue } from '../../../constants';
import type { AppConnectionRequest } from '../../../states';
import RequiredMark from '../../require-mark';

const emptyRemote = { endpoint: '', username: '', password: '', database: '', warehouse: '', role: '' };
type RemoteField = keyof typeof emptyRemote;
// Keep desktop directory handles out of the built-in connection schema and HTTP payloads.
export function useAppConnectionForm(form: UseFormReturn<FieldValues>, request?: AppConnectionRequest, getNetwork?: () => RemoteNetwork | undefined, networkDirty = false) {
    const [appId, setAppId] = useState(request?.appId);
    const [selection, setSelection] = useState<DirectorySelection | undefined>(request?.connection?.directory);
    const [remote, setRemote] = useState({ ...emptyRemote, ...request?.connection?.remote });
    const name: string = useWatch({ control: form.control, name: 'connection.name' }) ?? '';
    const t = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const { data: access } = useCurrentOrganizationAccess();
    const permissions = access?.permissions;
    const server = useServerApps();
    const connection = request?.connection;

    const client = useQueryClient();
    const bridge = useAppsClient();
    const apps = useApps();
    const installed = apps.data?.installed.find(app => app.manifest.id === appId);
    const driver = installed?.manifest.type === 'datasource' ? installed.manifest.driver : undefined;
    const fields = remoteFieldsOf(installed?.manifest);
    const [values, setValues] = useState<RemoteValues>({});
    const localRemote = !!fields && !server;
    const hasNetwork = localRemote && !!driver?.httpEndpoint;
    const network = () => (hasNetwork ? getNetwork?.() : undefined);
    const isRemote = driver?.fields[0].kind === 'remote';
    const allowed =
        permissions?.data.read &&
        (connection ? permissions.connection.update && connection.canUpdate !== false : permissions.connection.create) &&
        apps.data?.capabilities?.canBindDirectory !== false;
    const directories = useQuery({
        queryKey: ['app-directories', access?.organizationId, access?.userId, 'options', appId],
        enabled: Boolean(!isRemote && allowed && server && access && appId && installed?.enabled),
        queryFn: () => server!.directories(appId!),
        retry: false,
    });
    const openConnection = useOpenAppConnection();
    const test = useMutation({
        mutationFn: ({ appId, config }: { appId: string; config: string | RemoteDraft }) =>
            bridge!.testConnection(appId, config, localRemote ? values : isRemote ? connection?.id : undefined, network()),
        gcTime: 0,
        networkMode: 'always',
    });
    const save = useMutation({
        mutationFn: (input: SaveConnection) => bridge!.saveConnection(hasNetwork && 'handle' in input && input.handle !== undefined ? { ...input, network: network() } : input),
        gcTime: 0,
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const choose = useMutation({
        mutationFn: () => bridge!.chooseDirectory(),
        networkMode: 'always',
    });
    const resetTest = test.reset;
    const resetSave = save.reset;
    const clearNetworkStatus = useCallback(() => {
        resetTest();
        resetSave();
    }, [resetTest, resetSave]);
    const busy = choose.isPending || test.isPending || save.isPending;
    const error = directories.error ?? choose.error ?? test.error ?? save.error;
    const available = allowed && apps.isSuccess && installed?.enabled && driver;
    const parsed = remoteDraft.safeParse({
        endpoint: remote.endpoint.trim().replace(/\/$/, ''),
        username: remote.username.trim(),
        password: connection?.remote && !remote.password ? undefined : remote.password,
        database: remote.database.trim() || undefined,
        warehouse: remote.warehouse.trim() || undefined,
        role: remote.role.trim() || undefined,
    });
    const remoteReady =
        parsed.success && (parsed.data.password !== undefined || (parsed.data.endpoint === connection?.remote?.endpoint && parsed.data.username === connection.remote.username));
    const ready = Boolean(
        available && !busy && (isRemote ? remoteReady : localRemote || (selection && (!server || directories.data?.some(item => item.handle === selection.handle)))),
    );
    const keepBinding = connection && !server && !isRemote && !selection && !(hasNetwork && networkDirty) && !Object.keys(values).length ? connection : undefined;
    const canSave = Boolean(available && !busy && (keepBinding || ready));
    const validName = name.trim().length > 0 && name.trim().length <= 120;

    function select(id?: string) {
        if (busy || connection || appId === id) return;
        test.reset();
        save.reset();
        choose.reset();
        setSelection(undefined);
        setRemote(emptyRemote);
        form.clearErrors();
        setValues({});
        setAppId(id);
    }

    function pick(directory?: DirectorySelection) {
        if (!directory) return;
        test.reset();
        save.reset();
        setSelection(directory);
        if (!form.getValues('connection.name')?.trim()) form.setValue('connection.name', directory.label.slice(0, 120), { shouldDirty: true });
    }

    return {
        appId,
        hasNetwork,
        clearNetworkStatus,
        managed: Boolean(server),
        fields,
        values,
        change(v: RemoteValues) {
            setValues(v);
            test.reset();
            save.reset();
        },
        directories: directories.data ?? (apps.data?.storageProfiles ?? []).filter(s => s.appId === appId && driver?.methods.includes('objectStorage')),
        loadingDirectories: directories.isLoading,
        pick,
        select,
        installed,
        loading: apps.isLoading,
        unavailable: available ? null : apps.error ? errorLabel(apps.error) : t(!allowed ? 'denied' : !installed ? 'missing' : !driver ? 'incompatible' : 'disabled'),
        error: error ? errorLabel(error) : null,
        busy,
        editing: Boolean(connection),
        testing: test.isPending,
        saving: save.isPending,
        tested: test.isSuccess,
        canTest: ready,
        canSave: canSave && validName,
        selection,
        remote,
        changeRemote(field: RemoteField, value: string) {
            test.reset();
            save.reset();
            setRemote(previous => ({ ...previous, [field]: value }));
        },
        choose() {
            if (!available || busy) return;
            choose.mutate(undefined, { onSuccess: directory => pick(directory ?? undefined) });
        },
        test() {
            if (!ready || !appId) return;
            save.reset();
            test.mutate({ appId, config: isRemote ? parsed.data! : (selection?.handle ?? '') });
        },
        save(onSaved: () => void) {
            if (!canSave || !appId || !validName) return;
            const metadata = {
                appId,
                id: connection?.id,
                name: name.trim(),
                environment: normalizeConnectionEnvironmentValue(form.getValues('connection.environment')) || null,
                tags: normalizeConnectionTagColorValue(form.getValues('connection.tags')) || null,
            };
            const input: SaveConnection = keepBinding
                ? { ...metadata, metadataOnly: true, id: keepBinding.id, configVersion: keepBinding.configVersion }
                : isRemote
                  ? { ...metadata, remote: parsed.data! }
                  : localRemote
                    ? { ...metadata, handle: '', remote: values }
                    : { ...metadata, handle: selection!.handle };
            save.mutate(input, {
                onSuccess: record => {
                    onSaved();
                    openConnection(record, installed);
                },
            });
        },
    };
}

export type AppConnectionForm = ReturnType<typeof useAppConnectionForm>;

export function AppConnectionFields({ app }: { app: AppConnectionForm }) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const manifest = app.installed?.manifest;
    const field = manifest?.type === 'datasource' ? manifest.driver.fields[0] : undefined;
    if (app.loading) return <DelayedLoader />;
    if (app.unavailable)
        return (
            <p role="alert" className="text-sm text-destructive">
                {app.unavailable}
            </p>
        );
    return (
        <>
            {field?.kind === 'remote' &&
                (Object.keys(emptyRemote) as RemoteField[]).map(key => (
                    <div key={key} className="space-y-2">
                        <Label htmlFor={'app-remote-' + key}>
                            {t(`remoteFields.${key}`)}
                            {(key === 'endpoint' || key === 'username') && <RequiredMark />}
                        </Label>
                        <Input
                            id={'app-remote-' + key}
                            type={key === 'password' ? 'password' : 'text'}
                            autoComplete={key === 'password' ? 'new-password' : 'off'}
                            value={app.remote[key]}
                            disabled={app.busy}
                            placeholder={key === 'endpoint' ? 'https://host:443' : key === 'password' && app.editing ? t('remoteFields.keepPassword') : undefined}
                            onChange={event => app.changeRemote(key, event.target.value)}
                        />
                    </div>
                ))}
            {app.fields && !app.managed ? (
                <>
                    {app.editing && app.hasNetwork && <p className="text-sm text-muted-foreground">{tc('ConnectionContent.Remote edit hint')}</p>}
                    <RemoteFields fields={app.fields} values={app.values} change={app.change} disabled={app.busy} />
                </>
            ) : (
                field?.kind !== 'remote' &&
                manifest?.type === 'datasource' && (
                    <div className="space-y-2">
                        <Label htmlFor="app-directory-label">
                            {t(app.managed ? 'databaseName' : 'directory')}
                            {(app.managed || !app.editing) && <RequiredMark />}
                        </Label>
                        {!app.managed && app.directories.length > 0 && (
                            <Select
                                value={app.directories.find(d => d.handle === app.selection?.handle)?.handle ?? ''}
                                disabled={app.busy}
                                onValueChange={handle => app.pick(app.directories.find(d => d.handle === handle))}
                            >
                                <SelectTrigger aria-label="Amazon S3 / MinIO">
                                    <SelectValue placeholder="Amazon S3 / MinIO" />
                                </SelectTrigger>
                                <SelectContent>
                                    {app.directories.map(d => (
                                        <SelectItem key={d.handle} value={d.handle}>
                                            {d.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                        {app.selection?.location && (
                            <div className="text-xs text-muted-foreground break-all">
                                s3://{app.selection.location.bucket}/{app.selection.location.prefix} · {app.selection.location.region} ·{' '}
                                {app.selection.location.endpoint ?? 'Amazon S3'} {app.selection.location.pathStyle ? '(path-style)' : ''}
                            </div>
                        )}
                        {app.managed ? (
                            <Select
                                value={app.selection?.handle ?? ''}
                                disabled={app.busy || app.loadingDirectories || !app.directories.length}
                                onValueChange={handle => app.pick(app.directories.find(item => item.handle === handle))}
                            >
                                <SelectTrigger id="app-directory-label" className="w-full" aria-describedby="app-directory-hint">
                                    <SelectValue placeholder={t(app.loadingDirectories ? 'working' : app.directories.length ? 'selectDatabase' : 'noAssignment')} />
                                </SelectTrigger>
                                <SelectContent>
                                    {app.directories.map(item => (
                                        <SelectItem key={item.handle} value={item.handle}>
                                            {item.label}
                                            {app.directories.some(other => other.handle !== item.handle && other.label === item.label) && (
                                                <code className="text-xs text-muted-foreground">{item.handle.slice(0, 8)}</code>
                                            )}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : (
                            <div className="flex gap-2">
                                <Input
                                    id="app-directory-label"
                                    readOnly
                                    value={app.selection?.label ?? ''}
                                    placeholder={t(app.editing ? 'keepDirectory' : 'chooseDirectory')}
                                    aria-describedby="app-directory-hint"
                                />
                                <Button type="button" variant="outline" id="app-connection-directory" disabled={app.busy} onClick={app.choose}>
                                    {tc('ConnectionContent.Choose')}
                                </Button>
                            </div>
                        )}
                        <p id="app-directory-hint" className="text-xs text-muted-foreground">
                            {t(
                                app.managed && !app.loadingDirectories && !app.error && !app.directories.length
                                    ? 'requestAssignment'
                                    : app.fields
                                      ? 'remoteSelect'
                                      : app.managed
                                        ? 'managedHint'
                                        : 'existingOnly',
                            )}
                        </p>
                    </div>
                )
            )}
            {!app.hasNetwork && <AppConnectionFeedback app={app} />}
        </>
    );
}

export function AppConnectionFeedback({ app }: { app: AppConnectionForm }) {
    const t = useTranslations('Connections');
    if (app.error) {
        return (
            <p role="alert" className="text-sm text-destructive">
                {app.error}
            </p>
        );
    }
    if (!app.tested || !app.installed) return null;
    return (
        <p role="status" className="text-sm">
            {t('Connection test success', { version: app.installed.manifest.version })}
        </p>
    );
}
