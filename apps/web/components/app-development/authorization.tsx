'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Database, FlaskConical, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { viewConfig, type AppViewConfig, type DesktopDevBridge, type DevProject } from '@getdory/app-protocol';
import { includesSources } from '@dory/shared/types/source-scope';

import { BackendPermissions } from '@/components/app-center/backend-settings';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useConnections } from '@/app/(app)/[organization]/connections/hooks/use-connections';
import { useDatabases } from '@/hooks/use-databases';
import { executeActionClient } from '@/lib/actions/client';
import { canUseConnectionApp } from '@/lib/apps/navigation';
import { capabilityLabels } from '@/lib/apps/permissions';
import { useAppError } from '@/lib/apps/client';
import { sourceFor, suggestFields, type DevTable, type DevColumn } from '@/lib/apps/development';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogFooter, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { DelayedLoader } from '@/components/ui/delayed-loader';

type Option = { label: string; value: string };
function Picker({ id, label, value, options, onChange }: { id: string; label: string; value?: string; options: Option[]; onChange: (value: string) => void }) {
    return (
        <div className="grid min-w-0 gap-1.5">
            <span className="text-xs font-medium">{label}</span>
            <Select value={value ?? ''} onValueChange={value => value !== null && onChange(value)}>
                <SelectTrigger data-testid={'dev-' + id} aria-label={label} size="sm" className="w-full">
                    <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                    {options.map(option => (
                        <SelectItem key={option.value} value={option.value}>
                            {option.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

type FormProps = { connectionId: string; organizationId: string; config?: AppViewConfig; onChange: (config?: AppViewConfig) => void };

function TableMapping({ connectionId, organizationId, config, onChange }: FormProps) {
    const t = useTranslations('AppDevelopment');
    const center = useTranslations('AppCenter');
    const databases = useDatabases(connectionId);
    const [db, setDb] = useState(config?.source.database ?? '');
    const initial = config?.source;
    const [table, setTable] = useState(initial ? (initial.schema && initial.schema !== 'main' ? initial.schema + '.' : '') + initial.table : '');
    const [overrides, setOverrides] = useState<Partial<AppViewConfig>>(config ?? {});
    const database = databases.databases.some(item => item.value === db) ? db : '';
    const key = ['app-dev-metadata', organizationId, connectionId, database];
    const tables = useQuery({
        queryKey: key,
        enabled: !!database,
        retry: false,
        gcTime: 0,
        queryFn: async ({ signal }) =>
            (await executeActionClient<{ tables: DevTable[] }>('schema.listTables', { connectionId, database }, { signal, currentConnectionId: connectionId, organizationId }))
                .tables,
    });
    const selected = tables.data?.find(item => item.name === table);
    const columns = useQuery({
        queryKey: [...key, table],
        enabled: !!selected,
        retry: false,
        gcTime: 0,
        queryFn: async ({ signal }) =>
            (
                await executeActionClient<{ columns: DevColumn[] }>(
                    'schema.describeTable',
                    { connectionId, database, table },
                    { signal, currentConnectionId: connectionId, organizationId },
                )
            ).columns,
    });
    const list = columns.data ?? [];
    const mapping = useMemo(() => ({ ...suggestFields(columns.data ?? []), ...overrides }), [columns.data, overrides]);
    const options = list.map(col => ({ value: col.columnName, label: col.columnName + (col.columnType ? ' · ' + col.columnType : '') }));
    useEffect(() => {
        if (!selected || !columns.data?.some(item => item.columnName === mapping.timeField) || !columns.data.some(item => item.columnName === mapping.message)) {
            onChange();
            return;
        }
        const next = viewConfig.safeParse({ ...mapping, source: sourceFor(database, selected) });
        onChange(next.data);
    }, [columns.data, selected, mapping, database, onChange]);
    function change(patch: Partial<AppViewConfig>) {
        setOverrides({ ...overrides, ...patch });
    }
    return (
        <>
            {!!databases.databases.length && (
                <Picker
                    id="database"
                    value={database}
                    options={databases.databases}
                    label={center('databaseName')}
                    onChange={value => {
                        setDb(value);
                        setTable('');
                        setOverrides({});
                        onChange();
                    }}
                />
            )}
            {tables.data && (
                <Picker
                    id="table"
                    value={table}
                    options={tables.data.map(item => ({ value: item.name, label: item.name }))}
                    label={t('table')}
                    onChange={value => {
                        setTable(value);
                        setOverrides({});
                        onChange();
                    }}
                />
            )}
            {(databases.loading || tables.isLoading || columns.isLoading) && <DelayedLoader />}
            {databases.error || tables.isError || columns.isError ? (
                <Button variant="outline" size="sm" onClick={() => void (databases.error ? databases.refresh() : tables.isError ? tables.refetch() : columns.refetch())}>
                    {center('retry')}
                </Button>
            ) : (
                ((!databases.loading && !databases.databases.length) || tables.data?.length === 0 || columns.data?.length === 0) && (
                    <p className="text-sm text-muted-foreground">{t('noMetadata')}</p>
                )
            )}
            {selected && list.length > 0 && (
                <>
                    <Picker id="time" label={t('time')} value={mapping.timeField} options={options} onChange={timeField => change({ timeField })} />
                    <Picker
                        id="unit"
                        label={t('unit')}
                        value={mapping.timeUnit}
                        options={['native', 's', 'ms', 'us', 'ns'].map(unit => ({ label: unit === 'native' ? t('native') : 'Unix · ' + unit, value: unit }))}
                        onChange={unit => change({ timeUnit: viewConfig.shape.timeUnit.parse(unit) })}
                    />
                    <Picker id="message" label={t('message')} value={mapping.message} options={options} onChange={message => change({ message })} />
                </>
            )}
        </>
    );
}

type Props = { project: DevProject; bridge: DesktopDevBridge; onApproved: () => void; onDismiss?: () => void };
export function Authorization({ project, bridge, onApproved, onDismiss }: Props) {
    const t = useTranslations('AppDevelopment');
    const center = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const { manifest, id, revision } = project;
    const pending = project.status === 'pending';
    const [live, setLive] = useState(Boolean(!pending && project.live));
    const [selected, setSelected] = useState(project.live?.connectionId ?? '');
    const [config, setConfig] = useState(project.live?.config);
    const access = useCurrentOrganizationAccess();
    const permissions = access.data?.permissions;
    const canGrant = Boolean(
        manifest.type === 'connection' && access.isSuccess && permissions?.workspace.read && permissions.connection.read && permissions.connection.update && permissions.data.read,
    );
    const sources = useConnections(access.data?.organizationId, canGrant && live);
    const options =
        canGrant && access.data
            ? (sources.data?.filter(
                  ({ connection }) => canUseConnectionApp(manifest, connection, access.data!) && includesSources(access.data?.sourceScope, [connection.id], 'write'),
              ) ?? [])
            : [];
    const connectionId = options.find(item => item.connection.id === selected)?.connection.id;
    const grant = live && connectionId && config ? { connectionId, config } : undefined;
    const action = useMutation({
        networkMode: 'always',
        mutationFn: async (approve: boolean) => {
            if (!approve) return bridge.stop(id);
            if (live && !grant) throw new Error('FORBIDDEN');
            if (pending) await bridge.approve(id, revision, grant);
            else await bridge.configure(id, grant ?? null, project.reader);
            onApproved();
        },
    });
    const cancel = () => {
        if (!action.isPending) {
            if (onDismiss) onDismiss();
            else action.mutate(false);
        }
    };
    const capabilities = manifest.type === 'connection' ? manifest.permissions : manifest.driver.capabilities;
    return (
        <Dialog
            disablePointerDismissal
            open
            onOpenChange={open => {
                if (!open) cancel();
            }}
        >
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" showCloseButton={!pending}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <ShieldCheck className="size-5 text-primary" />
                        {t(pending ? 'approval' : 'source', { name: manifest.name })}
                    </DialogTitle>
                    <DialogDescription>{t(manifest.type === 'connection' ? 'trust' : 'driverTrust')}</DialogDescription>
                </DialogHeader>
                <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-xs">
                    <div className="break-all font-medium">
                        {manifest.id} · v{manifest.version}
                    </div>
                    <code className="block break-all text-muted-foreground">{project.project}</code>
                    <p className="pt-1 font-medium">{center(manifest.type === 'connection' ? 'connectionPermissions' : 'driverCapabilities')}</p>
                    <p>{capabilities.map(key => center(capabilityLabels[key])).join(' · ')}</p>
                    {manifest.backend && <BackendPermissions backend={manifest.backend} />}
                    {manifest.type === 'datasource' && !!manifest.driver.methods.length && <p className="font-mono">{manifest.driver.methods.join(', ')}</p>}
                </div>
                {manifest.type === 'connection' && (
                    <>
                        <div className="flex gap-2">
                            <Button className="flex-1" data-testid="dev-sample" variant={!live ? 'secondary' : 'outline'} aria-pressed={!live} onClick={() => setLive(false)}>
                                <FlaskConical />
                                {t('sample')}
                            </Button>
                            <Button
                                className="flex-1"
                                data-testid="dev-live"
                                variant={live ? 'secondary' : 'outline'}
                                aria-pressed={live}
                                onClick={() => setLive(true)}
                                disabled={!canGrant}
                            >
                                <Database />
                                {t('live')}
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">{t(live ? 'grantHint' : canGrant ? 'sampleHint' : 'editorHint')}</p>
                        {live && access.data && (
                            <div className="grid grid-cols-2 gap-3">
                                {sources.isError ? (
                                    <Button variant="outline" size="sm" onClick={() => void sources.refetch()}>
                                        {center('retry')}
                                    </Button>
                                ) : sources.isLoading ? (
                                    <DelayedLoader />
                                ) : !options.length ? (
                                    <p className="col-span-2 text-sm">{center('noConnections')}</p>
                                ) : (
                                    <Picker
                                        id="connection"
                                        value={connectionId}
                                        options={options.map(({ connection }) => ({ value: connection.id, label: connection.name + ' · ' + connection.type }))}
                                        label={center('connection')}
                                        onChange={id => {
                                            setSelected(id);
                                            setConfig(undefined);
                                        }}
                                    />
                                )}
                                {connectionId && (
                                    <TableMapping key={connectionId} organizationId={access.data.organizationId} connectionId={connectionId} config={config} onChange={setConfig} />
                                )}
                            </div>
                        )}
                    </>
                )}
                {action.isError && (
                    <p role="alert" className="text-destructive text-sm">
                        {errorLabel(action.error)}
                    </p>
                )}
                <DialogFooter>
                    <Button data-testid="dev-decline" variant="outline" disabled={action.isPending} onClick={cancel}>
                        {t(pending ? 'decline' : 'cancel')}
                    </Button>
                    <Button data-testid={live ? 'dev-grant' : 'dev-approve'} disabled={action.isPending || (live && !grant)} onClick={() => action.mutate(true)}>
                        {t(live ? 'grant' : pending ? 'approve' : 'useSample')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
