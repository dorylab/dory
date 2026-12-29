'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { AlertCircle, ChevronDown, CodeXml, Database, ExternalLink, FlaskConical, Moon, PanelBottom, RefreshCw, RotateCw, Square, Sun } from 'lucide-react';
import type { BackendTrace, DevProject } from '@getdory/app-protocol';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SnapshotConsole } from '@/components/app-workspace/snapshot-console';
import { PluginPage } from '@/components/app-workspace/workspace';
import { Explorer } from '@/components/app-workspace/plugin-explorer';
import { AppFailure } from '@/components/app-workspace/session';
import { useAppError } from '@/lib/apps/client';
import { inspectCalls, mergeRequest, type DevRequest } from '@/lib/apps/development';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Authorization } from './authorization';
import { DevelopmentFrame } from './frame';
import { useDevelopment } from './host';
import { Inspector, type InspectorTab } from './inspector';

type Props = { organization: string; id: string; viewId: string };

export function DevelopmentWorkspace(props: Props) {
    const dev = useDevelopment();
    const t = useTranslations('AppDevelopment');
    const center = useTranslations('AppCenter');
    if (dev === undefined || (dev && !dev.active && dev.loading)) return <DelayedLoader />;
    if (!dev?.active || dev.active.id !== props.id) {
        if (dev?.error) return <AppFailure error={dev.error} retry={dev.reload} />;
        return (
            <div className="m-auto space-y-3 p-6 text-center">
                <p className="text-sm text-muted-foreground">{t('ended')}</p>
                <Link href={'/' + encodeURIComponent(props.organization) + '/apps?tab=development'} className={buttonVariants({ variant: 'outline' })}>
                    {center('title')}
                </Link>
            </div>
        );
    }
    return <Preview key={props.id} {...props} project={dev.active} dev={dev} />;
}

type Context = NonNullable<ReturnType<typeof useDevelopment>>;
function Preview({ organization, id, viewId, project, dev }: Props & { project: DevProject; dev: Context }) {
    const { session, error, bridge, reload } = dev;
    const { manifest } = project;
    const t = useTranslations('AppDevelopment');
    const label = useAppError();
    const { locale, setLocale } = dev;
    const { resolvedTheme, setTheme } = useTheme();
    const [settings, setSettings] = useState(false);
    const [tab, setTab] = useState<InspectorTab | null>(null);
    const [requests, setRequests] = useState<DevRequest[]>([]);
    const [traceState, setTraceState] = useState<{ sid: string; rows: BackendTrace[] }>();
    const sid = session?.sessionId;
    useEffect(
        () =>
            bridge.onEvent(event => {
                if (event.type === 'backend' && sid && event.sessionId === sid)
                    setTraceState(previous => ({ sid, rows: [event.trace, ...(previous?.sid === sid ? previous.rows : [])].slice(0, 200) }));
            }),
        [bridge, sid],
    );
    const [runtimeError, setRuntimeError] = useState('');
    const command = useMutation({
        networkMode: 'always',
        mutationFn: (action: 'stop' | 'browser' | 'restartDriver' | 'role') =>
            action === 'role' ? bridge.configure(id, project.live ?? null, !project.reader) : bridge[action](id),
    });
    const frame = useMemo(() => {
        function record(next: DevRequest) {
            setRequests(previous => mergeRequest(previous, next));
        }
        return { id, locale, events: bridge, bridge: inspectCalls(bridge, record), onError: setRuntimeError, record };
    }, [bridge, id, locale]);
    const view = session?.manifest.workspace.views.find(v => v.id === viewId);
    const issue = project.error || runtimeError || (command.error && label(command.error)) || (error ? label(error) : undefined) || undefined;
    const failed = requests.filter(item => item.status === 'error').length;
    const restart = () => command.mutate('restartDriver');
    const refresh = () => {
        setRuntimeError('');
        command.reset();
        reload();
    };
    const dark = resolvedTheme === 'dark';
    const source = project.live?.config.source;
    return (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" data-testid="dev-workspace">
            <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b bg-muted/20 px-2 py-1.5" role="toolbar" aria-label={t('development')}>
                <Badge variant="secondary" className="gap-1 text-primary">
                    <CodeXml className="size-3" /> DEV
                </Badge>
                <span className="mr-2 min-w-16 max-w-48 truncate text-sm font-medium" title={manifest.name}>
                    {manifest.name}
                </span>
                {manifest.type === 'connection' ? (
                    <>
                        <Button size="sm" variant="outline" data-testid="dev-source" title={t('source', { name: manifest.name })} onClick={() => setSettings(true)}>
                            {source ? <Database /> : <FlaskConical />}
                            <span className="max-w-44 truncate">{source ? [source.database, source.schema, source.table].filter(Boolean).join('.') : t('sample')}</span>
                            <ChevronDown />
                        </Button>
                        {!source && (
                            <Select value={project.reader ? 'reader' : 'editor'} onValueChange={() => command.mutate('role')} disabled={command.isPending}>
                                <SelectTrigger size="sm" aria-label={t('role')} data-testid="dev-role">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="editor">{t('editor')}</SelectItem>
                                    <SelectItem value="reader">{t('reader')}</SelectItem>
                                </SelectContent>
                            </Select>
                        )}
                    </>
                ) : (
                    <Button size="sm" variant="outline" onClick={restart} data-testid="dev-restart-driver" disabled={command.isPending}>
                        <RotateCw />
                        {t('restart')}
                    </Button>
                )}
                <div className="ml-auto flex items-center gap-1">
                    <Select value={locale} onValueChange={value => value !== null && setLocale(value)}>
                        <SelectTrigger size="sm" aria-label={t('locale')} data-testid="dev-locale">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {['en', 'zh', 'ja', 'es'].map(value => (
                                <SelectItem key={value} value={value}>
                                    {value.toUpperCase()}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button size="icon-sm" variant="ghost" onClick={() => setTheme(dark ? 'light' : 'dark')} title={t('theme')} aria-label={t('theme')}>
                        {dark ? <Sun /> : <Moon />}
                    </Button>
                    <Button size="icon-sm" variant="ghost" onClick={refresh} title={t('reload')} aria-label={t('reload')} data-testid="dev-reload">
                        <RefreshCw />
                    </Button>
                    <Button size="icon-sm" variant="ghost" onClick={() => command.mutate('browser')} title={t('browser')} aria-label={t('browser')} data-testid="dev-browser">
                        <ExternalLink />
                    </Button>
                    {(issue || failed > 0) && (
                        <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setTab('errors')}>
                            <AlertCircle />
                            {failed + Number(Boolean(issue))}
                        </Button>
                    )}
                    <Button size="sm" variant={tab ? 'secondary' : 'outline'} onClick={() => setTab(tab ? null : 'requests')} aria-expanded={!!tab} data-testid="dev-inspector">
                        <PanelBottom />
                        {t('inspector')}
                    </Button>
                    <Button
                        size="icon-sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={command.isPending}
                        onClick={() => command.mutate('stop')}
                        title={t('stop')}
                        aria-label={t('stop')}
                        data-testid="dev-stop"
                    >
                        <Square />
                    </Button>
                </div>
            </div>
            {issue && tab !== 'errors' && (
                <button className="truncate bg-destructive/10 px-3 py-1.5 text-left font-mono text-xs text-destructive" role="alert" onClick={() => setTab('errors')}>
                    {issue}
                </button>
            )}
            <div className="min-h-0 flex-1">
                <Group orientation="vertical" id="dev-inspector-group">
                    <Panel id="dev-preview" minSize="25%">
                        <DevelopmentFrame.Provider value={frame}>
                            {error ? (
                                <AppFailure error={error} retry={refresh} />
                            ) : !session || !view ? (
                                <DelayedLoader />
                            ) : 'path' in view ? (
                                <PluginPage key={session.sessionId + locale} session={session} organization={organization} connectionId={session.connection.id} viewId={viewId} />
                            ) : view.builtin === 'dory.sql-console' ? (
                                <SnapshotConsole key={session.sessionId} session={session} organization={organization} />
                            ) : (
                                <Explorer key={session.sessionId} session={session} organization={organization} />
                            )}
                        </DevelopmentFrame.Provider>
                    </Panel>
                    {tab && <Separator className="h-1 bg-border transition-colors hover:bg-primary/50" />}
                    {tab && (
                        <Panel id="dev-inspector-panel" defaultSize="33%" minSize="18%" maxSize="75%">
                            <Inspector
                                key={sid}
                                traces={traceState && traceState.sid === sid ? traceState.rows : []}
                                active={tab}
                                select={setTab}
                                session={session}
                                project={project}
                                bridge={bridge}
                                requests={requests}
                                error={issue}
                                clear={() => {
                                    setRequests(previous => previous.filter(item => item.status === 'pending'));
                                    setRuntimeError('');
                                    setTraceState(undefined);
                                    command.reset();
                                }}
                                restart={restart}
                                reload={refresh}
                            />
                        </Panel>
                    )}
                </Group>
            </div>
            {settings && <Authorization project={project} bridge={bridge} onApproved={() => setSettings(false)} onDismiss={() => setSettings(false)} />}
        </div>
    );
}
