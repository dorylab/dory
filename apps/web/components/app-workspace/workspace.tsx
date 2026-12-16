'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { backendContext, backendCallSchema, connectionCall, MAX_MESSAGE, authorizeCall, type AppSession } from '@getdory/app-protocol';
import { LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';
import { z } from 'zod';

import { writeSqlConsoleTableHandoff } from '@/lib/client/sql-console-handoff';
import { useFrameBridge, useFrameUpdates } from '@/components/app-development/frame';
import { BackendAccess } from '@/components/app-center/backend-access';
import { useAppsClient, useServerApps } from '@/lib/apps/transport';
import { mountFrame, requestToken } from '@/lib/apps/frame';
import { readAppTheme, syncAppTheme } from '@/lib/apps/theme';
import { restoreViewState, viewTarget, workspaceTable } from '@/lib/apps/workspace';

import { AppFailure, PluginSessionBoundary } from './session';

type Params = { organization: string; connectionId: string; viewId: string };
const request = z.strictObject({ id: z.string().min(1).max(128), method: z.string().max(64), params: z.record(z.string(), z.unknown()) });
const openView = z.strictObject({ view: z.string().max(128), params: z.strictObject({ table: z.string().max(1024).optional() }).optional() });

export function AppWorkspace(props: Params) {
    return <PluginSessionBoundary {...props}>{session => <PluginPage {...props} session={session} />}</PluginSessionBoundary>;
}

export function PluginPage({ session, organization, viewId }: Params & { session: AppSession }) {
    const hostLocale = useLocale();
    const { bridge: transport, dev } = useFrameBridge();
    const devId = dev?.id;
    const record = dev?.record;
    const locale = dev?.locale ?? hostLocale;
    const server = useServerApps();
    const apps = useAppsClient();
    const router = useRouter();
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const frame = useRef<HTMLIFrameElement>(null);
    useFrameUpdates(frame, session.origin, !failed);
    const active = useRef<MessagePort | null>(null);
    const [urlTable, setUrlTable] = useQueryState('table', parseAsString);
    const currentTable = useRef(urlTable);
    const selectTable = useEffectEvent((value: unknown) => {
        const table = workspaceTable(value);
        if (table && table !== currentTable.current) {
            currentTable.current = table;
            void setUrlTable(table, { history: 'replace' });
        }
    });
    // Reload only for an external change to this view's URL, never on a save from the frame itself.
    useEffect(() => {
        if (urlTable === currentTable.current) return;
        currentTable.current = urlTable;
        setReady(false);
        setAttempt(n => n + 1);
    }, [urlTable]);
    useEffect(() => {
        if (failed) return;
        const iframe = frame.current;
        const { view } = viewTarget(organization, session, viewId);
        if (!iframe || !('path' in view) || !transport || Boolean(server) !== session.origin.startsWith('/dory-app/')) {
            setFailed(true);
            return;
        }
        const bridge = transport;
        const sid = session.sessionId;
        const deadline = setTimeout(() => setFailed(true), 15000);
        const requests = new Map<string, string>();
        const pending = new Map<string, { seq: number; done: (error?: string) => void }>();
        let writes = Promise.resolve();
        let stopThemeSync: (() => void) | undefined;
        function release() {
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
                stopThemeSync = syncAppTheme(port1);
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
                            if (available && definition)
                                available.methods = available.methods.filter(
                                    name => (!allowed || allowed.includes(name)) && (canEdit || !definition.methods[name].permissions.includes('config.write')),
                                );
                            result = {
                                backend: available,
                                appId: session.manifest.id,
                                appType: session.manifest.type,
                                connectionId: session.connection.id,
                                connectionName: session.connection.name,
                                driverId: session.connection.driverId,
                                viewId,
                                workspaceMode: session.manifest.workspace.mode,
                                ...readAppTheme(),
                                locale,
                                capabilities: session.capabilities,
                                methods: session.methods,
                            };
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
                        } else if (method === 'openView') {
                            const dest = openView.parse(params);
                            const target = viewTarget(organization, session, dest.view, dest.params?.table ?? currentTable.current ?? undefined, devId);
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
                                    selectTable(restored.table);
                                    result = restored;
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
    }, [session, attempt, locale, organization, viewId, router, failed, transport, server, devId, record, apps]);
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
            <iframe
                ref={frame}
                title={session.manifest.name}
                className="size-full border-0"
                sandbox={server ? 'allow-scripts' : 'allow-scripts allow-same-origin'}
                referrerPolicy="no-referrer"
            />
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
