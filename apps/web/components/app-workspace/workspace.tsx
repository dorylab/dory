'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useStore } from 'jotai';
import {
    resultSetSchema,
    type ResultSet,
    aiAuthorizeSchema,
    getAvailableBuiltinViews,
    hasNativeExplorerEntry,
    backendContext,
    backendCallSchema,
    connectionCall,
    MAX_MESSAGE,
    authorizeCall,
    pluginTaskRequest,
    saveTextDownload,
    type AppSession,
} from '@getdory/app-protocol';
import { LoaderCircle } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { parseAsBoolean, parseAsString, useQueryState } from 'nuqs';
import { z } from 'zod';

import { writeSqlConsoleTableHandoff } from '@/lib/client/sql-console-handoff';
import { useFrameBridge, useFrameUpdates } from '@/components/app-development/frame';
import { AiAccess, type AiPrompt } from '@/components/app-center/ai-access';
import { BackendAccess } from '@/components/app-center/backend-access';
import { useAppsIdentity, useAppsClient, useServerApps } from '@/lib/apps/transport';
import { mountFrame, requestToken } from '@/lib/apps/frame';
import { readAppTheme, syncAppTheme } from '@/lib/apps/theme';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { initialWorkspaceTarget, restoreViewState, viewTarget, workspaceTable } from '@/lib/apps/workspace';

import { SaveResultsDialog } from './save-results-dialog';
import { AppFailure, PluginSessionBoundary, usePluginSession } from './session';

type Params = { organization: string; connectionId: string; viewId: string };
const request = z.strictObject({ id: z.string().min(1).max(128), method: z.string().max(64), params: z.record(z.string(), z.unknown()) });
const openView = z.strictObject({
    view: z.string().max(128),
    params: z.strictObject({ database: z.string().min(1).max(1024).optional(), table: z.string().max(1024).optional(), version: z.int().positive().optional() }).optional(),
});

export function AppWorkspace(props: Params) {
    // Bookmarks and connection switchers may still link to a removed local view.
    const { session } = usePluginSession();
    const router = useRouter();
    const [database] = useQueryState('database', parseAsString);
    const [table] = useQueryState('table', parseAsString);
    const target =
        session && session.connection.id === props.connectionId && hasNativeExplorerEntry(session.manifest) && getAvailableBuiltinViews(session).includes('dory.explorer')
            ? viewTarget(props.organization, session, 'dory.explorer', table ?? undefined, undefined, undefined, database ?? undefined).url
            : null;
    useEffect(() => {
        if (target) router.replace(target);
    }, [router, target]);
    if (target) return <DelayedLoader />;
    return <PluginSessionBoundary {...props}>{session => <PluginPage {...props} session={session} />}</PluginSessionBoundary>;
}

export function PluginPage(props: Params & { session: AppSession }) {
    const { dev } = useFrameBridge();
    const router = useRouter();
    const [launch, setLaunch] = useQueryState('launch', parseAsBoolean);
    const { organization, session, viewId } = props;
    const target = launch ? initialWorkspaceTarget(organization, session, viewId, dev?.id) : null;

    useEffect(() => {
        if (target) router.replace(target);
        else if (launch) void setLaunch(null, { history: 'replace' });
    }, [launch, target, router, setLaunch]);

    return target ? <DelayedLoader /> : <PluginFrame {...props} />;
}

function PluginFrame({ session, organization, viewId }: Params & { session: AppSession }) {
    const hostLocale = useLocale();
    const store = useStore();
    const { bridge: transport, dev } = useFrameBridge();
    const devId = dev?.id;
    const record = dev?.record;
    const locale = dev?.locale ?? hostLocale;
    const server = useServerApps();
    const apps = useAppsClient();
    const actor = useAppsIdentity();
    const aiClient = dev?.events ?? apps;
    const [prompt, setPrompt] = useState<AiPrompt | null>(null);
    const router = useRouter();
    const canSaveResults = !devId && !server && !!apps?.saveResultFile && session.manifest.type === 'datasource' && session.capabilities.includes('data.scan');
    const [results, setResults] = useState<{ sid: string; data: ResultSet } | null>(null);
    const saving = useRef<string | null>(null);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const frame = useRef<HTMLIFrameElement>(null);
    useFrameUpdates(frame, session.origin, !failed);
    const active = useRef<MessagePort | null>(null);
    const [urlTable, setUrlTable] = useQueryState('table', parseAsString);
    const [requestedReplay] = useQueryState('replay', parseAsString);
    // Settings is an intercepted route. Its search parameters belong to the
    // overlay, not to the mounted app behind it.
    const settingsOpen = usePathname().split('/')[2] === 'settings';
    const [replayId, setReplayId] = useState(requestedReplay);
    useEffect(() => {
        if (!settingsOpen) setReplayId(requestedReplay);
    }, [settingsOpen, requestedReplay]);
    const currentTable = useRef(urlTable);
    const selectTable = useEffectEvent((value: unknown) => {
        const table = workspaceTable(value);
        if (!settingsOpen && table && table !== currentTable.current) {
            currentTable.current = table;
            void setUrlTable(table, { history: 'replace' });
        }
    });
    // Reload only for an external change to this view's URL, never on a save from the frame itself.
    useEffect(() => {
        // A URL without a table resumes the app's current selection. This
        // also handles nuqs briefly returning null while a modal is closing.
        if (settingsOpen || !urlTable || urlTable === currentTable.current) return;
        currentTable.current = urlTable;
        setReady(false);
        setAttempt(n => n + 1);
    }, [urlTable, settingsOpen]);
    useEffect(() => {
        if (failed) return;
        const iframe = frame.current;
        const { view } = viewTarget(organization, session, viewId);
        if (!iframe || !('path' in view) || !transport || Boolean(server) !== session.origin.startsWith('/dory-app/')) {
            setFailed(true);
            return;
        }
        const bridge = transport;
        const canDownload = session.manifest.type === 'datasource' && session.capabilities.includes('data.scan');
        const sid = session.sessionId;
        const deadline = setTimeout(() => setFailed(true), 15000);
        const requests = new Map<string, string>();
        const pending = new Map<string, { seq: number; done: (error?: string) => void }>();
        let writes = Promise.resolve();
        // All comparison groups use this one native dialog. Recheck the
        // persisted policy after the preceding request completes.
        let confirmations = Promise.resolve();
        let activePrompt: { id: string; dismiss: () => void } | undefined;
        let stopThemeSync: (() => void) | undefined;
        function release() {
            activePrompt?.dismiss();
            stopThemeSync?.();
            stopThemeSync = undefined;
            active.current?.close();
            active.current = null;
            for (const id of requests.values()) void bridge.cancel(sid, id).catch(() => {});
            for (const item of pending.values()) item.done('CANCELLED');
            requests.clear();
        }
        const off = mountFrame(
            iframe,
            session.origin,
            view.path,
            port1 => {
                release();
                active.current = port1;
                stopThemeSync = syncAppTheme(port1, store);
                const current = () => active.current === port1;
                async function handle(input: unknown) {
                    if (!current()) return;
                    const ack = z.strictObject({ type: z.literal('ack'), id: z.string(), seq: z.number().int() }).safeParse(input);
                    if (ack.success) {
                        const item = pending.get(ack.data.id);
                        if (item && item.seq === ack.data.seq) item.done();
                        return;
                    }
                    const cancel = z.object({ type: z.literal('cancel'), id: z.string() }).safeParse(input);
                    if (cancel.success) {
                        const id = requests.get(cancel.data.id);
                        if (id) {
                            pending.get(cancel.data.id)?.done('CANCELLED');
                            requests.delete(cancel.data.id);
                            if (activePrompt?.id === cancel.data.id) activePrompt.dismiss();
                            await bridge.cancel(sid, id).catch(() => {});
                        }
                        return;
                    }
                    const parsed = request.safeParse(input);
                    if (!parsed.success) return;
                    const { id, method, params } = parsed.data;
                    if (requests.has(id)) return;
                    if (requests.size >= 32) {
                        port1.postMessage({ id, error: 'APP_BUSY' });
                        return;
                    }
                    const token = requestToken();
                    // These operations terminate in the renderer, before reaching a driver.
                    const local = record && (method === 'ready' || method === 'getContext' || method === 'openView');
                    const started = local ? performance.now() : 0;
                    const operation = method === 'openView' ? 'workspace.openView' : 'app.' + method;
                    if (local) record({ id: token, method: operation, status: 'pending' });
                    requests.set(id, token);
                    const valid = () => current() && requests.get(id) === token;
                    try {
                        if (new TextEncoder().encode(JSON.stringify(input)).length > MAX_MESSAGE) throw new Error('MESSAGE_TOO_LARGE');
                        let result: unknown;
                        if (method === 'ready') {
                            clearTimeout(deadline);
                            setReady(true);
                        } else if (method === 'getContext') {
                            const services: Record<string, boolean> = {};
                            let allowed: string[] | undefined;
                            let canEdit = true;
                            const definition = session.manifest.backend;
                            if (definition) {
                                if (devId) {
                                    for (const alias of Object.keys(definition.services ?? {})) services[alias] = true;
                                } else {
                                    const status = await apps?.backendManage?.(session.manifest.id, session.connection.id, { action: 'status' }).catch(() => null);
                                    const list = z
                                        .object({
                                            policy: z.object({ methods: z.array(z.string()) }).nullable(),
                                            canEdit: z.boolean(),
                                            services: z.array(z.object({ service: z.string(), approved: z.boolean(), configured: z.boolean(), granted: z.boolean() })),
                                        })
                                        .safeParse(status);
                                    allowed = list.success ? list.data.policy?.methods : [];
                                    canEdit = list.success && list.data.canEdit;
                                    if (list.success) for (const entry of list.data.services) services[entry.service] = entry.approved && entry.configured && entry.granted;
                                }
                            }
                            const available = backendContext(session.manifest, viewId, session, services);
                            const availableBuiltinViews = getAvailableBuiltinViews(session);
                            if (available && definition)
                                available.methods = available.methods.filter(
                                    name => (!allowed || allowed.includes(name)) && (canEdit || !definition.methods[name].permissions.includes('config.write')),
                                );
                            if (available?.ai && definition) {
                                available.ai = available.ai.filter(
                                    p => !!aiClient?.backendManage && available.methods.some(name => definition.methods[name].permissions.includes(p)),
                                );
                            }
                            result = {
                                canSaveResults,
                                backend: available,
                                appId: session.manifest.id,
                                appType: session.manifest.type,
                                connectionId: session.connection.id,
                                connectionName: session.connection.name,
                                driverId: session.connection.driverId,
                                viewId,
                                workspaceMode: session.manifest.workspace.mode,
                                availableBuiltinViews,
                                ...readAppTheme(store),
                                locale,
                                capabilities: session.capabilities,
                                methods: [
                                    ...session.methods.filter(m => m !== 'openSnapshotConsole'),
                                    ...(canDownload ? ['downloadFile'] : []),
                                    ...(session.capabilities.includes('sql.query') && availableBuiltinViews.includes('dory.sql-console') ? ['openSnapshotConsole'] : []),
                                ],
                            };
                        } else if (canDownload && method === 'invoke' && params.method === 'downloadFile') {
                            saveTextDownload(params.args, locale);
                        } else if (method === 'backend') {
                            const call = backendCallSchema.parse({ ...params, viewId, locale });
                            if (!bridge.backendCall || !session.manifest.backend) throw Error('FORBIDDEN');
                            result = await bridge.backendCall(
                                sid,
                                token,
                                call,
                                event =>
                                    new Promise<void>((resolve, reject) => {
                                        if (!valid() || pending.has(id)) return reject(Error('CANCELLED'));
                                        function done(error?: string) {
                                            clearTimeout(timer);
                                            pending.delete(id);
                                            if (error) reject(Error(error));
                                            else resolve();
                                        }
                                        const timer = setTimeout(() => done('BACKEND_TIMEOUT'), 30000);
                                        pending.set(id, { seq: event.seq, done });
                                        port1.postMessage({ id, event });
                                    }),
                            );
                        } else if (method === 'ai.authorize' || method === 'ai.openSettings') {
                            const capabilities = backendContext(session.manifest, viewId, session)?.ai;
                            const manage = aiClient?.backendManage;
                            if (!capabilities?.length || !manage) throw Error('FORBIDDEN');
                            if (method === 'ai.openSettings') {
                                router.push('/' + encodeURIComponent(organization) + '/settings/ai');
                            } else {
                                const request = aiAuthorizeSchema.parse(params);
                                if (!capabilities.includes(request.purpose === 'embedding' ? 'ai.embed' : 'ai.rerank')) throw Error('FORBIDDEN');
                                const confirm = async () => {
                                    if (!valid()) return false;
                                    const ask = (action: string) => manage(session.manifest.id, session.connection.id, { action, request });
                                    const status = z.object({ approved: z.boolean(), model: z.string(), provider: z.string() }).parse(await ask('ai.status'));
                                    if (!valid()) return false;
                                    if (status.approved) return true;
                                    const accepted = await new Promise<boolean>(resolve => {
                                        const finish = (answer: boolean) => {
                                            activePrompt = undefined;
                                            setPrompt(null);
                                            resolve(answer);
                                        };
                                        activePrompt = { id, dismiss: () => finish(false) };
                                        setPrompt({ request, model: status.model, provider: status.provider, finish });
                                    });
                                    if (!accepted || !valid()) return false;
                                    return z.object({ approved: z.boolean() }).parse(await ask('ai.approve')).approved;
                                };
                                const response = confirmations.then(confirm);
                                confirmations = response.then(
                                    () => {},
                                    () => {},
                                );
                                result = await response;
                            }
                        } else if (method === 'saveResults') {
                            if (!canSaveResults) throw new Error('FORBIDDEN');
                            if (saving.current === sid) throw new Error('APP_BUSY');
                            const data = resultSetSchema.parse(params);
                            saving.current = sid;
                            setResults({ sid, data });
                        } else if (method === 'openView') {
                            const dest = openView.parse(params);
                            const target = viewTarget(
                                organization,
                                session,
                                dest.view,
                                dest.params?.table ?? currentTable.current ?? undefined,
                                devId,
                                dest.params?.version,
                                dest.params?.database,
                            );
                            await writes;
                            if (valid()) router.push(target.url);
                        } else if (method === 'getViewState' || method === 'saveViewState') {
                            const call = connectionCall.parse({ method, params });
                            const extension = session.manifest.type === 'connection';
                            if (call.method !== 'getViewState' && call.method !== 'saveViewState') throw new Error('INVALID_REQUEST');
                            if (!extension && call.params.viewId) throw new Error('FORBIDDEN');
                            if (call.method === 'getViewState') {
                                await writes;
                                if (!valid()) return;
                                if (extension) {
                                    result = await bridge.connectionCall(sid, token, call);
                                } else {
                                    const saved = await bridge.getState(sid, viewId);
                                    if (!valid()) return;
                                    const restored = restoreViewState(saved, currentTable.current);
                                    // Replay is transient and scoped in the app's per-user storage. Never persist a URL override.
                                    if (replayId && /^[a-f0-9-]{36}$/.test(replayId) && session.manifest.backend?.methods?.getReplay?.views.includes(viewId)) {
                                        result = { ...restored, replayId };
                                    } else {
                                        selectTable(restored.table);
                                        result = restored;
                                    }
                                }
                            } else {
                                if (extension) {
                                    writes = writes
                                        .catch(() => {})
                                        .then(async () => {
                                            if (valid()) await bridge.connectionCall(sid, token, call);
                                        });
                                } else {
                                    const next = call.params.state;
                                    selectTable(next.table);
                                    writes = server ? bridge.setState(sid, viewId, next) : writes.catch(() => {}).then(() => bridge.setState(sid, viewId, next));
                                }
                                await writes;
                            }
                        } else if (session.manifest.type === 'connection') {
                            const call = connectionCall.parse({ method, params });
                            if (call.method === 'openSqlConsole') {
                                if (!session.capabilities.includes('workspace.openSqlConsole')) throw new Error('FORBIDDEN');
                                await writes;
                                if (!valid()) return;
                                const sql = await bridge.connectionCall(sid, token, call);
                                if (!valid()) return;
                                if (typeof sql !== 'string') throw new Error('INVALID_REQUEST');
                                writeSqlConsoleTableHandoff({ connectionId: session.connection.id, kind: 'generated-query', sql });
                                router.push('/' + encodeURIComponent(organization) + '/' + encodeURIComponent(session.connection.id) + '/sql-console');
                            } else {
                                result = await bridge.connectionCall(sid, token, call);
                            }
                        } else if (method === 'pluginTask') {
                            if (!actor?.userId || session.manifest.type !== 'datasource' || !session.manifest.driver.mutations) throw Error('FORBIDDEN');
                            const args = pluginTaskRequest.parse(params);
                            const { userId, organizationId } = actor;
                            const send = async (payload: object) => {
                                const response = await fetch('/api/apps/tasks', {
                                    method: 'POST',
                                    headers: { 'content-type': 'application/json', 'x-dory-user-id': userId, 'x-dory-organization-id': organizationId },
                                    body: JSON.stringify({
                                        connectionId: session.connection.id,
                                        appId: session.manifest.id,
                                        configVersion: session.connection.configVersion,
                                        version: session.manifest.version,
                                        args: payload,
                                    }),
                                });
                                const data = await response.json();
                                if (!response.ok) throw Error(data.error ?? 'FORBIDDEN');
                                return data;
                            };
                            if (args.op === 'confirm' || args.op === 'change') {
                                let details = JSON.stringify(args);
                                if (args.op === 'confirm') {
                                    const { task } = await send({ op: 'status' });
                                    if (!task || task.status !== 'ready' || task.offset !== args.offset || task.id !== args.id) throw Error('SNAPSHOT_CHANGED');
                                    details = JSON.stringify({
                                        action: task.action,
                                        mutation: task.mutation,
                                        options: task.options,
                                        selector: task.selector,
                                        count: task.end - task.offset,
                                        total: task.total,
                                        firstIds: task.items.slice(0, 3).map((item: { id: string }) => item.id),
                                    });
                                }
                                if (
                                    !valid() ||
                                    !window.confirm(
                                        [
                                            session.manifest.name,
                                            session.connection.name,
                                            locale.startsWith('zh')
                                                ? '确认执行变更？'
                                                : locale.startsWith('ja')
                                                  ? '変更を適用しますか？'
                                                  : locale.startsWith('es')
                                                    ? '¿Aplicar cambios?'
                                                    : 'Apply changes?',
                                            details,
                                        ].join('\n'),
                                    )
                                )
                                    throw Error('CANCELLED');
                            }
                            result = await send(args);
                        } else {
                            const call = authorizeCall(session, { method, params });
                            result = await bridge.call(sid, token, call);
                        }
                        if (local) record({ id: token, method: operation, status: 'success', duration: Math.round(performance.now() - started) });
                        if (valid()) port1.postMessage({ id, result });
                    } catch (error) {
                        const code = String(error).match(/\b[A-Z][A-Z_]{2,50}$/)?.[0] ?? 'INVALID_REQUEST';
                        if (local) record({ id: token, method: operation, status: 'error', duration: Math.round(performance.now() - started), code });
                        if (valid()) port1.postMessage({ id, error: code });
                    } finally {
                        if (valid()) pending.get(id)?.done('CANCELLED');
                        if (valid()) requests.delete(id);
                    }
                }
                port1.onmessage = evt => void handle(evt.data);
            },
            session.manifest.apiVersion,
        );
        return () => {
            clearTimeout(deadline);
            off();
            release();
        };
    }, [session, attempt, locale, organization, viewId, router, failed, transport, server, devId, record, actor, apps, aiClient, replayId, store, canSaveResults]);
    if (failed)
        return (
            <AppFailure
                error="APP_HEALTH_FAILED"
                retry={() => {
                    setReady(false);
                    setFailed(false);
                    setAttempt(n => n + 1);
                }}
            />
        );
    return (
        <div className="relative h-full min-h-0 flex-1 overflow-hidden">
            {canSaveResults && apps && results?.sid === session.sessionId && (
                <SaveResultsDialog
                    result={results.data}
                    apps={apps}
                    organization={organization}
                    sessionId={session.sessionId}
                    onClose={() => {
                        saving.current = null;
                        setResults(null);
                    }}
                />
            )}
            <iframe
                ref={frame}
                title={session.manifest.name}
                className="size-full border-0"
                sandbox={server ? 'allow-scripts' : 'allow-scripts allow-same-origin'}
                referrerPolicy="no-referrer"
            />
            {prompt && <AiAccess prompt={prompt} app={session.manifest.name} connection={session.connection.name} />}
            {!devId && apps && session.manifest.backend?.services && (
                <BackendAccess
                    connectionName={session.connection.name}
                    appId={session.manifest.id}
                    connectionId={session.connection.id}
                    client={apps}
                    onGranted={() => setAttempt(n => n + 1)}
                />
            )}
            {!ready && (
                <div className="absolute inset-0 grid place-items-center bg-background">
                    <LoaderCircle role="status" className="size-5 animate-spin text-muted-foreground" />
                </div>
            )}
        </div>
    );
}
