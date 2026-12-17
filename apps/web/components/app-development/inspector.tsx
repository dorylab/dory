'use client';

import type { DesktopDevBridge } from '@dory/app-host/dev-services';
import { TestService } from './service';
import { useQuery, useMutation } from '@tanstack/react-query';
import { RefreshCw, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { BackendTrace, AppSession, DevProject } from '@getdory/app-protocol';
import { RevokeAi } from '@/components/app-center/ai-access';
import { useAppError } from '@/lib/apps/client';
import { declaredFeatures, type DevRequest } from '@/lib/apps/development';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { DelayedLoader } from '@/components/ui/delayed-loader';

export type InspectorTab = 'backend' | 'contracts' | 'logs' | 'services' | 'requests' | 'errors' | 'permissions' | 'storage' | 'driver';
type InspectorProps = {
    project: DevProject;
    bridge: DesktopDevBridge;
    session?: AppSession;
    requests: DevRequest[];
    traces: BackendTrace[];
    error?: string;
    active: InspectorTab;
    select: (tab: InspectorTab | null) => void;
    clear: () => void;
    restart: () => void;
    reload: () => void;
};

function Storage({ sessionId, bridge, reload }: { sessionId: string; bridge: DesktopDevBridge; reload: () => void }) {
    const t = useTranslations('AppDevelopment');
    const label = useAppError();
    const data = useQuery({ queryKey: ['app-development-storage', sessionId], queryFn: () => bridge.storage(sessionId), gcTime: 0, networkMode: 'always', retry: false });
    const clear = useMutation({ mutationFn: () => bridge.clearStorage(sessionId), onSuccess: reload, networkMode: 'always' });
    return (
        <div className="space-y-2 p-3">
            <div className="flex items-center gap-2">
                <p className="mr-auto text-xs text-muted-foreground">{t('storageHint')}</p>
                <Button size="icon-sm" aria-label={t('reload')} variant="ghost" disabled={data.isFetching} onClick={() => void data.refetch()}>
                    <RefreshCw />
                </Button>
                <Button size="sm" data-testid="dev-clear-storage" variant="outline" disabled={clear.isPending} onClick={() => clear.mutate()}>
                    <Trash2 />
                    {t('clear')}
                </Button>
            </div>
            {(data.error || clear.error) && (
                <p className="text-destructive" role="alert">
                    {label(data.error ?? clear.error)}
                </p>
            )}
            {data.isLoading ? <DelayedLoader /> : <pre className="whitespace-pre-wrap break-all rounded-md bg-muted/50 p-2 text-xs">{JSON.stringify(data.data, null, 2)}</pre>}
        </div>
    );
}

export function Inspector({ session, project, bridge, requests, traces, error, active, select, clear, restart, reload }: InspectorProps) {
    const t = useTranslations('AppDevelopment');
    const label = useAppError();
    const tabs: InspectorTab[] = ['requests', 'errors', 'permissions', 'storage'];
    const manifest = project.manifest;
    if (manifest.backend) tabs.push('backend', 'contracts', 'logs', 'services');
    if (manifest.type === 'datasource') tabs.push('driver');
    const granted = new Set<string>([...(session?.capabilities ?? []), ...(session?.methods ?? [])]);
    const rows = active === 'errors' ? requests.filter(item => item.status === 'error') : requests;
    const cancel = useMutation({ mutationFn: (id: string) => bridge.cancel(session!.sessionId, id), networkMode: 'always' });
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex items-center gap-2 overflow-x-auto border-b px-2 py-1">
                <Tabs value={active} onValueChange={value => select(tabs.find(tab => tab === value) ?? 'requests')}>
                    <TabsList>
                        {tabs.map(tab => (
                            <TabsTrigger key={tab} data-testid={'dev-tab-' + tab} value={tab}>
                                {t(tab)}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </Tabs>
                <div className="ml-auto flex items-center gap-1">
                    {(active === 'requests' || active === 'errors') && (
                        <Button variant="ghost" size="icon-sm" aria-label={t('clear')} title={t('clear')} onClick={clear}>
                            <Trash2 />
                        </Button>
                    )}
                    <Button variant="ghost" size="icon-sm" aria-label={t('close')} onClick={() => select(null)}>
                        <X />
                    </Button>
                </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto text-xs">
                {(active === 'requests' || active === 'errors') && (
                    <>
                        {active === 'errors' && error && <pre className="m-3 whitespace-pre-wrap break-all rounded-lg bg-destructive/10 p-3 text-destructive">{error}</pre>}
                        {cancel.error && (
                            <p role="alert" className="p-2 text-destructive">
                                {label(cancel.error)}
                            </p>
                        )}
                        {rows.length ? (
                            <table className="w-full text-left text-xs">
                                <thead className="sticky top-0 bg-muted text-muted-foreground">
                                    <tr>
                                        {(['method', 'status', 'duration', 'rows', 'code'] as const).map(key => (
                                            <th key={key} className="px-3 py-1.5 font-medium">
                                                {t(key)}
                                            </th>
                                        ))}
                                        <th />
                                    </tr>
                                </thead>
                                <tbody className="font-mono tabular-nums">
                                    {rows.map(item => (
                                        <tr key={item.id} className="border-b last:border-0 hover:bg-muted/30">
                                            <td className="px-3 py-1.5">{item.method}</td>
                                            <td className={item.status === 'error' ? 'px-3 text-destructive' : 'px-3'}>{t(item.status)}</td>
                                            <td className="px-3">{item.duration !== undefined ? item.duration + ' ms' : '—'}</td>
                                            <td className="px-3">{item.rows ?? '—'}</td>
                                            <td className="px-3">{item.code}</td>
                                            <td>
                                                {item.status === 'pending' &&
                                                    session &&
                                                    !item.method.startsWith('storage.') &&
                                                    !item.method.startsWith('app.') &&
                                                    item.method !== 'workspace.openView' && (
                                                        <Button size="sm" variant="ghost" onClick={() => cancel.mutate(item.id)}>
                                                            {t('cancel')}
                                                        </Button>
                                                    )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        ) : (
                            !(active === 'errors' && error) && <p className="p-4 text-muted-foreground">{t(active === 'errors' ? 'noErrors' : 'noRequests')}</p>
                        )}
                    </>
                )}
                {active === 'permissions' &&
                    session &&
                    Object.values(manifest.backend?.methods ?? {}).some(m => m.permissions.includes('ai.embed') || m.permissions.includes('ai.rerank')) && (
                        <RevokeAi key={session.sessionId} client={bridge} appId={manifest.id} connectionId={session.connection.id} />
                    )}
                {active === 'permissions' && (
                    <div className="space-y-2 p-3">
                        <div className="flex flex-wrap gap-x-3 text-muted-foreground">
                            <code>
                                {manifest.id} · v{manifest.version}
                            </code>
                            <span>Dory App API v{manifest.apiVersion}</span>
                            <span>{session?.connection.name}</span>
                        </div>
                        {declaredFeatures(project).map(name => (
                            <div key={name} className="flex max-w-md items-center justify-between border-b pb-1.5">
                                <code>{name}</code>
                                <span className={granted.has(name) ? 'text-primary' : 'text-muted-foreground'}>{t(granted.has(name) ? 'allowed' : 'denied')}</span>
                            </div>
                        ))}
                    </div>
                )}
                {active === 'services' && session && (
                    <div className="space-y-3 p-3">
                        {Object.keys(manifest.backend?.services ?? {}).map(alias => (
                            <TestService key={alias} alias={alias} bridge={bridge} session={session} reader={project.reader} />
                        ))}
                        {!Object.keys(manifest.backend?.services ?? {}).length && '—'}
                    </div>
                )}
                {active === 'contracts' && project.contract && (
                    <div className="space-y-2 p-3">
                        <p className="break-all font-mono text-muted-foreground">
                            v{project.contract.contractVersion} · SHA-256 {project.contractDigest}
                        </p>
                        {Object.entries(project.contract.methods).map(([name, schema]) => (
                            <details key={name} className="rounded-md border p-2">
                                <summary className="cursor-pointer font-mono">{name}</summary>
                                <pre className="mt-2 whitespace-pre-wrap break-all bg-muted/50 p-2">{JSON.stringify(schema, null, 2)}</pre>
                            </details>
                        ))}
                    </div>
                )}
                {(active === 'backend' || active === 'logs') && (
                    <div className="space-y-2 p-3">
                        {active === 'backend' && (
                            <p className="flex flex-wrap gap-3 text-muted-foreground">
                                <span>TypeScript · QuickJS · ABI {manifest.backend?.abiVersion}</span>
                                <span>
                                    {t('buildRevision')} {project.revision}
                                </span>
                                {project.buildDurationMs !== undefined && (
                                    <span>
                                        {t('lastBuild')} {Math.round(project.buildDurationMs)} ms
                                    </span>
                                )}
                            </p>
                        )}
                        {active === 'backend' &&
                            Object.entries(manifest.backend?.methods ?? {}).map(([key, spec]) => (
                                <div key={key} className="flex gap-3 border-b pb-2">
                                    <code>{key}</code>
                                    <span className="text-muted-foreground">{[...spec.permissions, ...(spec.driverMethods ?? [])].join(' · ')}</span>
                                </div>
                            ))}
                        {traces.length === 0 && <span className="text-muted-foreground">{t('noRequests')}</span>}
                        {traces
                            .filter(row => (row.kind === 'log') === (active === 'logs'))
                            .map((row, index) => (
                                <div key={index} className="flex gap-3 font-mono">
                                    <span className="text-muted-foreground">{row.requestId.slice(0, 8)}</span>
                                    <span>
                                        {row.kind === 'operation' ? '↳ ' : ''}
                                        {row.method}
                                    </span>
                                    <span>{row.durationMs} ms</span>
                                    {row.bytes !== undefined && <span>{Math.ceil(row.bytes / 1024)} KiB</span>}
                                    <span className="break-all">{row.summary}</span>
                                </div>
                            ))}
                    </div>
                )}
                {active === 'storage' && session && <Storage sessionId={session.sessionId} bridge={bridge} reload={reload} />}
                {active === 'driver' && manifest.type === 'datasource' && (
                    <div className="space-y-2 p-3">
                        <p className="font-medium">
                            {manifest.driver.name} · {manifest.driver.id}
                        </p>
                        <code>{manifest.driver.entry}</code>
                        <p className="text-muted-foreground">{t('driverTrust')}</p>
                        <Button size="sm" variant="outline" onClick={restart}>
                            <RefreshCw />
                            {t('restart')}
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
