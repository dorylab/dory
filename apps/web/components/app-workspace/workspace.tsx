'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { HOST_API, MAX_MESSAGE, authorizeCall, type AppSession } from '@dory/app-protocol';
import { LoaderCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';
import { useTheme } from 'next-themes';
import { z } from 'zod';

import { appsBridge } from '@/lib/apps/client';
import { workspaceMode } from '@/lib/apps/navigation';
import { restoreViewState, viewTarget, workspaceTable } from '@/lib/apps/workspace';

import { AppFailure, PluginSessionBoundary } from './session';

type Params = { organization: string; connectionId: string; viewId: string };
const request = z.strictObject({ id: z.string().min(1).max(128), method: z.string().max(64), params: z.record(z.string(), z.unknown()) });
const openView = z.strictObject({ view: z.string().max(128), params: z.strictObject({ table: z.string().max(1024).optional() }).optional() });
const state = z.record(z.string(), z.unknown());

export function AppWorkspace(props: Params) {
    return <PluginSessionBoundary {...props}>{session => <PluginPage {...props} session={session} />}</PluginSessionBoundary>;
}

function PluginPage({ session, organization, viewId }: Params & { session: AppSession }) {
    const { resolvedTheme } = useTheme();
    const locale = useLocale();
    const router = useRouter();
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const frame = useRef<HTMLIFrameElement>(null);
    const active = useRef<MessagePort | null>(null);
    const theme = useRef('light');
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
        theme.current = resolvedTheme === 'dark' ? 'dark' : 'light';
        active.current?.postMessage({ type: 'theme', theme: theme.current });
    }, [resolvedTheme]);
    useEffect(() => {
        if (failed) return;
        const iframe = frame.current;
        const { view } = viewTarget(organization, session, viewId);
        if (!iframe || !('path' in view)) return;
        const bridge = appsBridge();
        const sid = session.sessionId;
        const deadline = setTimeout(() => setFailed(true), 15000);
        const requests = new Map<string, string>();
        let writes = Promise.resolve();
        function release() {
            active.current?.close();
            active.current = null;
            for (const id of requests.values()) void bridge.cancel(sid, id).catch(() => {});
            requests.clear();
        }
        function connect(event: MessageEvent) {
            if (event.source !== iframe?.contentWindow || event.origin !== session.origin || event.data?.type !== 'dory:hello' || event.data.hostApi !== HOST_API) return;
            release();
            const { port1, port2 } = new MessageChannel();
            active.current = port1;
            const current = () => active.current === port1;
            async function handle(input: unknown) {
                if (!current()) return;
                const cancel = z.object({ type: z.literal('cancel'), id: z.string() }).safeParse(input);
                if (cancel.success) {
                    const id = requests.get(cancel.data.id);
                    if (id) {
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
                const token = crypto.randomUUID();
                requests.set(id, token);
                const valid = () => current() && requests.get(id) === token;
                try {
                    if (new TextEncoder().encode(JSON.stringify(input)).length > MAX_MESSAGE) throw new Error('MESSAGE_TOO_LARGE');
                    let result: unknown;
                    if (method === 'ready') {
                        clearTimeout(deadline);
                        setReady(true);
                    } else if (method === 'getContext') {
                        await writes;
                        const saved = await bridge.getState(sid, viewId);
                        if (!valid()) return;
                        const restored = restoreViewState(saved, currentTable.current);
                        selectTable(restored.table);
                        result = {
                            connectionId: session.connection.id,
                            name: session.connection.name,
                            viewId,
                            theme: theme.current,
                            locale,
                            mode: workspaceMode(session.manifest),
                            state: restored,
                        };
                    } else if (method === 'saveViewState') {
                        const next = state.parse(params.state);
                        selectTable(next.table);
                        writes = writes.catch(() => {}).then(() => bridge.setState(sid, viewId, next));
                        await writes;
                    } else if (method === 'openView') {
                        const dest = openView.parse(params);
                        const target = viewTarget(organization, session, dest.view, dest.params?.table ?? currentTable.current ?? undefined);
                        await writes;
                        if (valid()) router.push(target.url);
                    } else {
                        const call = authorizeCall(session, { method, params });
                        result = await bridge.call(sid, token, call);
                    }
                    if (valid()) port1.postMessage({ id, result });
                } catch (error) {
                    const code = String(error).match(/\b[A-Z][A-Z_]{2,50}$/)?.[0] ?? 'INVALID_REQUEST';
                    if (valid()) port1.postMessage({ id, error: code });
                } finally {
                    if (valid()) requests.delete(id);
                }
            }
            port1.onmessage = evt => void handle(evt.data);
            iframe?.contentWindow?.postMessage({ type: 'dory:connect', hostApi: HOST_API }, session.origin, [port2]);
        }
        window.addEventListener('message', connect);
        iframe.src = session.origin + view.path;
        return () => {
            clearTimeout(deadline);
            window.removeEventListener('message', connect);
            release();
        };
    }, [session, attempt, locale, organization, viewId, router, failed]);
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
            <iframe ref={frame} title={session.manifest.name} className="size-full border-0" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />
            {!ready && (
                <div className="absolute inset-0 grid place-items-center bg-background">
                    <LoaderCircle role="status" className="size-5 animate-spin text-muted-foreground" />
                </div>
            )}
        </div>
    );
}
