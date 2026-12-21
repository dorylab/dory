'use client';

import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { remoteFieldsOf, type RemoteValues, type DirectoryOverview, type InstalledApp, type ManagedDirectory } from '@getdory/app-protocol';
import { FolderLock, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { appsKey, useAppError } from '@/lib/apps/client';
import { useServerApps } from '@/lib/apps/transport';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { RemoteNetworkSection, remoteNetworkValues, useRemoteNetworkForm } from '@/app/(app)/[organization]/connections/components/forms/network';
import { RemoteFields } from './remote-fields';

type EditorProps = {
    directory: ManagedDirectory;
    organizations: DirectoryOverview['organizations'];
    installed: InstalledApp[];
    remote: boolean;
    close: () => void;
};

function DirectoryEditor({ directory, organizations, installed, remote, close }: EditorProps) {
    const t = useTranslations('AppCenter');
    const tc = useTranslations('Connections');
    const server = useServerApps();
    const errorLabel = useAppError();
    const client = useQueryClient();
    const input = useId();
    const drivers = installed.filter(
        app =>
            app.manifest.type === 'datasource' &&
            (remote ? app.manifest.apiVersion === 2 : app.manifest.driver.fields[0].kind === 'directory') &&
            (app.enabled || app.manifest.id === directory.appId),
    );
    const [label, setLabel] = useState(directory.label);
    const [appId, setAppId] = useState(directory.appId ?? (drivers.length === 1 ? drivers[0].manifest.id : ''));
    const [organizationId, setOrganizationId] = useState(directory.organizationId);
    const [values, setValues] = useState<RemoteValues>({});
    const manifest = drivers.find(a => a.manifest.id === appId)?.manifest;
    const fields = remoteFieldsOf(manifest);
    const networkForm = useRemoteNetworkForm();
    const hasNetwork = manifest?.type === 'datasource' && !!manifest.driver.httpEndpoint;
    const network = () => (hasNetwork ? remoteNetworkValues(networkForm) : undefined);
    const test = useMutation({ mutationFn: () => server!.testRemote(appId, values, network()), gcTime: 0 });
    const revoke = !organizationId;
    const changesOwner = directory.organizationId && (directory.organizationId !== organizationId || directory.appId !== appId);
    const save = useMutation({
        gcTime: 0,
        mutationFn: () =>
            remote
                ? server!.assignRemote({
                      handle: directory.handle || undefined,
                      version: directory.version,
                      appId,
                      label: label.trim(),
                      organizationId,
                      remote: revoke ? undefined : values,
                      network: revoke ? undefined : network(),
                  })
                : server!.assign({ handle: directory.handle, version: directory.version, appId: revoke ? directory.appId! : appId, label: label.trim(), organizationId }),
        onSuccess: async () => {
            await Promise.all([client.invalidateQueries({ queryKey: ['app-directories'] }), client.invalidateQueries({ queryKey: appsKey })]);
            close();
        },
    });
    const resetTest = test.reset;
    const resetSave = save.reset;
    useEffect(() => {
        if (!hasNetwork) return;
        return networkForm.subscribe({
            formState: { values: true },
            callback: () => {
                resetTest();
                resetSave();
            },
        });
    }, [hasNetwork, networkForm, resetTest, resetSave]);
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open) close();
            }}
        >
            <DialogContent className="max-h-[85vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{t(remote ? 'remoteSources' : 'manageDirectory')}</DialogTitle>
                    <DialogDescription>{t(remote ? 'remotePolicy' : 'directoryPolicy')}</DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                    <Label htmlFor={input}>{t('databaseName')}</Label>
                    <Input id={input} value={label} maxLength={120} onChange={event => setLabel(event.target.value)} />
                </div>
                <div className="space-y-2">
                    <Label htmlFor={input + '-app'}>{t('application')}</Label>
                    <Select
                        value={appId}
                        onValueChange={id => {
                            setAppId(id);
                            setValues({});
                            networkForm.reset();
                            test.reset();
                        }}
                        disabled={!directory.available || (remote && !!directory.handle)}
                    >
                        <SelectTrigger id={input + '-app'} className="w-full">
                            <SelectValue placeholder={t('selectApp')} />
                        </SelectTrigger>
                        <SelectContent>
                            {drivers.map(({ manifest }) => (
                                <SelectItem key={manifest.id} value={manifest.id}>
                                    {manifest.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-2">
                    <Label htmlFor={input + '-organization'}>{t('organization')}</Label>
                    <Select value={organizationId ?? '-'} onValueChange={id => setOrganizationId(id === '-' ? null : id)}>
                        <SelectTrigger id={input + '-organization'} className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="-">{t('unassigned')}</SelectItem>
                            {organizations.map(team => (
                                <SelectItem key={team.id} value={team.id} disabled={!directory.available}>
                                    {team.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                {remote && fields && organizationId && (
                    <>
                        <RemoteFields
                            fields={fields}
                            values={values}
                            change={v => {
                                setValues(v);
                                test.reset();
                                save.reset();
                            }}
                            disabled={test.isPending || save.isPending}
                        />
                        {organizationId && hasNetwork && (
                            <>
                                <details className="space-y-3 rounded-md border p-3">
                                    <summary className="cursor-pointer text-sm font-medium">{tc('ConnectionContent.SSH Tunnel')}</summary>
                                    <RemoteNetworkSection form={networkForm} section="ssh" disabled={test.isPending || save.isPending} />
                                </details>
                                <details className="space-y-3 rounded-md border p-3">
                                    <summary className="cursor-pointer text-sm font-medium">{tc('ConnectionContent.TLS/SSL')}</summary>
                                    <RemoteNetworkSection form={networkForm} section="tls" disabled={test.isPending || save.isPending} />
                                </details>
                            </>
                        )}
                        <Button variant="outline" disabled={test.isPending || save.isPending} onClick={() => test.mutate()}>
                            {t(test.isSuccess ? 'remoteOK' : 'remoteTest')}
                        </Button>
                        {test.error && <p role="alert">{errorLabel(test.error)}</p>}
                    </>
                )}
                {changesOwner && (
                    <p className="text-sm text-destructive" role="status">
                        {t('transferImpact', { connections: directory.connections })}
                    </p>
                )}
                {save.error && (
                    <p className="text-sm text-destructive" role="alert">
                        {errorLabel(save.error)}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" onClick={close}>
                        {tc('Cancel')}
                    </Button>
                    <Button
                        variant={changesOwner ? 'destructive' : 'default'}
                        disabled={test.isPending || save.isPending || !label.trim() || (revoke ? !directory.organizationId : !directory.available || !appId)}
                        onClick={() => save.mutate()}
                    >
                        {save.isPending ? t('working') : t(revoke ? 'revoke' : changesOwner ? 'transfer' : 'saveAssignment')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function DataDirectories({ installed, userId, remote }: { remote: boolean; installed: InstalledApp[]; userId: string }) {
    const t = useTranslations('AppCenter');
    const organization = useOrganizationId();
    const server = useServerApps();
    const [editing, setEditing] = useState<ManagedDirectory>();
    const errorLabel = useAppError();
    const {
        data: overview,
        error,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: ['app-directories', organization, userId, 'admin'],
        queryFn: () => server!.overview(),
        enabled: Boolean(server),
        retry: false,
    });
    const data = overview && { ...overview, directories: overview.directories.filter(d => d.handle.startsWith('remote:') === remote) };
    const duplicates = new Set<string>();
    const names = new Set<string>();
    for (const { label } of data?.directories ?? []) {
        if (names.has(label)) duplicates.add(label);
        names.add(label);
    }
    return (
        <section className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">{t(remote ? 'remotePolicy' : 'directoryPolicy')}</p>
                <Button type="button" variant="ghost" size="sm" disabled={isFetching} onClick={() => void refetch()}>
                    <RotateCw />
                    {t('refresh')}
                </Button>
            </div>
            {remote && data && (
                <Button onClick={() => setEditing({ handle: '', label: '', appId: null, organizationId: null, version: 0, connections: 0, available: true })}>
                    {t('newRemote')}
                </Button>
            )}
            {isFetching && !data && <DelayedLoader />}
            {error && (
                <p className="text-sm text-destructive" role="alert">
                    {errorLabel(error)}
                </p>
            )}
            {data &&
                (data.directories.length ? (
                    <div className="overflow-auto rounded-xl border">
                        <table className="w-full text-left text-sm">
                            <thead className="bg-muted/50 text-muted-foreground">
                                <tr>
                                    {(['databaseName', 'application', 'organization', 'directoryStatus'] as const).map(key => (
                                        <th key={key} className="px-4 py-3 font-medium">
                                            {t(key)}
                                        </th>
                                    ))}
                                    <th />
                                </tr>
                            </thead>
                            <tbody>
                                {data.directories.map(item => (
                                    <tr key={item.handle} className="border-t">
                                        <td className="px-4 py-3 font-medium">
                                            <span className="inline-flex items-center gap-2">
                                                <FolderLock className="size-4 shrink-0 text-muted-foreground" />
                                                {item.label}
                                                {duplicates.has(item.label) && <code className="text-xs text-muted-foreground">{item.handle.slice(0, 8)}</code>}
                                            </span>
                                        </td>
                                        <td className="px-4 py-3">{installed.find(app => app.manifest.id === item.appId)?.manifest.name ?? item.appId ?? '—'}</td>
                                        <td className="px-4 py-3">{data.organizations.find(team => team.id === item.organizationId)?.name ?? t('unassigned')}</td>
                                        <td className="px-4 py-3">{t(!item.available ? 'mountMissing' : item.organizationId ? 'assigned' : 'available')}</td>
                                        <td className="px-4 py-3 text-right">
                                            <Button size="sm" variant="outline" onClick={() => setEditing(item)}>
                                                {t(remote ? 'remoteEdit' : item.organizationId ? 'manageDirectory' : 'assign')}
                                            </Button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">{t(remote ? 'remoteEmpty' : 'noDirectories')}</p>
                ))}
            {data && editing && (
                <DirectoryEditor remote={remote} directory={editing} installed={installed} organizations={data.organizations} close={() => setEditing(undefined)} />
            )}
        </section>
    );
}
