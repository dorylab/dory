import * as electron from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
const { ipcMain, safeStorage, utilityProcess } = electron;
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureWorker, dataOperation, readRerankDocuments, runBackend, type BackendArtifact, type Operation } from '@dory/app-host/backend';
import { aiRerankSchema, backendCallSchema, type AppSession, type BackendTrace, type BackendEvent, type AppsClient, type Manifest } from '@getdory/app-protocol';

export function initBackend() {
    configureWorker(() =>
        utilityProcess.fork(fileURLToPath(new URL('./backend-worker.js', import.meta.url)), [], {
            env: { LANG: 'en_US.UTF-8' },
            stdio: 'ignore',
            serviceName: 'Dory App Backend',
        }),
    );
}

function key(root: string) {
    if (!safeStorage.isEncryptionAvailable()) throw Error('CREDENTIALS_UNAVAILABLE');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const file = join(root, 'backend.key');
    if (!existsSync(file)) writeFileSync(file, safeStorage.encryptString(randomBytes(32).toString('base64')), { flag: 'wx', mode: 0o600 });
    return safeStorage.decryptString(readFileSync(file));
}
export function serviceProxy(
    event: IpcMainInvokeEvent,
    user: { userId: string; organizationId: string },
    host: { root: string; url: () => Promise<string>; runtimeSecret: () => string | undefined },
    check: () => void,
) {
    return async (manifest: Manifest | undefined, connectionId: string, input: { action: string; method?: string; [key: string]: unknown }, signal?: AbortSignal) => {
        check();
        const secret = host.runtimeSecret();
        if (!secret) throw Error('FORBIDDEN');
        const headers: Record<string, string> = {
            'x-dory-runtime-secret': secret,
            'x-dory-user-id': user.userId,
            'x-dory-organization-id': user.organizationId,
            'content-type': 'application/json',
        };
        if (input.action === 'bind' || input.method?.startsWith('http.')) headers['x-dory-backend-key'] = key(host.root);
        const response = await event.sender.session.fetch(new URL(await host.url()).origin + '/api/apps/backend/manage', {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'error',
            signal: signal ?? AbortSignal.timeout(15000),
            headers,
            body: JSON.stringify({ manifest, appId: manifest?.id ?? input.appId, connectionId, input: input.action === 'uninstall' ? { action: 'uninstall' } : input }),
        });
        check();
        if (input.method === 'http.stream' && response.ok && response.body) {
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            return (async function* () {
                let buffer = '';
                try {
                    for (;;) {
                        const { done, value } = await reader.read();
                        if (done) throw Error('SESSION_CLOSED');
                        buffer += value;
                        let n;
                        while ((n = buffer.indexOf('\n')) !== -1) {
                            check();
                            const frame = JSON.parse(buffer.slice(0, n));
                            buffer = buffer.slice(n + 1);
                            if (frame.error) throw Error('SERVICE_UNAVAILABLE');
                            if (frame.done) return;
                            yield frame.value;
                        }
                    }
                } finally {
                    await reader.cancel().catch(() => {});
                }
            })();
        }
        const reply = (await response.json()) as { result: unknown; error?: string };
        if (!response.ok || reply.error) throw Error(reply.error ?? 'FORBIDDEN');
        return reply.result;
    };
}

export type BackendBinding = {
    session: AppSession;
    bundle: BackendArtifact;
    controllers: Map<string, AbortController>;
    scope: string;
    check: () => Promise<void>;
    service: Operation;
    mock?: boolean;
    audit?: (info: { requestId: string; method: string; durationMs: number; bytes: number; code: string }) => Promise<unknown>;
    trace?: (entry: BackendTrace) => void;
};

function notify(event: IpcMainInvokeEvent, requestId: string, frame: BackendEvent, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const ack = 'apps:backend:ack:' + randomUUID();
        const done = (err?: string) => {
            clearTimeout(timer);
            ipcMain.removeListener(ack, listener);
            signal.removeEventListener('abort', cancel);
            if (err) reject(Error(err));
            else resolve();
        };
        const timer = setTimeout(() => done('BACKEND_TIMEOUT'), 30000);
        const cancel = () => done('CANCELLED');
        const listener = (source: Electron.IpcMainEvent) => {
            if (source.sender === event.sender && source.senderFrame === event.sender.mainFrame) done();
        };
        signal.addEventListener('abort', cancel, { once: true });
        ipcMain.on(ack, listener);
        event.sender.send('apps:backend:event', requestId, frame, ack);
    });
}
export function backendInvoker(
    event: IpcMainInvokeEvent,
    bridge: Pick<AppsClient, 'connectionCall' | 'call' | 'cancel'>,
    bind: (id: string, page: string, requestId: string, procedure: string) => Promise<BackendBinding>,
): NonNullable<AppsClient['backendCall']> {
    return async (sid, id, input) => {
        const call = backendCallSchema.parse(input);
        if (typeof id !== 'string' || !/^[-\w.]{1,128}$/.test(id) || !call.viewId) throw Error('INVALID_REQUEST');
        const binding = await bind(sid, call.viewId, id, call.method);
        const { session, controllers, bundle, scope, check, service, mock } = binding;
        if (controllers.has(id) || controllers.size >= 32) throw Error('APP_BUSY');
        const controller = new AbortController();
        controllers.set(id, controller);
        const start = Date.now();
        let bytes = 0,
            code = 'OK';
        try {
            const result = await runBackend({
                manifest: session.manifest,
                features: session,
                scope,
                connection: session.connection,
                call,
                signal: controller.signal,
                bundle,
                check,
                mock,
                measure: binding.trace ? bytes => binding.trace?.({ kind: 'memory', requestId: id, method: call.method, durationMs: Date.now() - start, bytes }) : undefined,
                log: (method, args) =>
                    binding.trace?.({
                        kind: 'log',
                        requestId: id,
                        method,
                        durationMs: Date.now() - start,
                        summary: typeof args[0] === 'string' ? args[0].slice(0, 500) : undefined,
                    }),
                onEvent: async frame => {
                    bytes += Buffer.byteLength(JSON.stringify(frame));
                    await notify(event, id, frame, controller.signal);
                },
                operation: async (method, args, signal) => {
                    const began = Date.now();
                    try {
                        if (/^(kv|config|http)\./.test(method) || (method.startsWith('ai.') && method !== 'ai.rerank')) return await service(method, args, signal);
                        // Production extension calls run serially in the Local Runtime.
                        // Keep their audit correlation ID identical to the parent call.
                        const token = !binding.trace && session.manifest.type === 'connection' ? id : randomUUID();
                        const abort = () => void bridge.cancel(sid, token).catch(() => {});
                        signal.addEventListener('abort', abort, { once: true });
                        try {
                            if (method === 'ai.rerank') {
                                const input = aiRerankSchema.parse(args[0]);
                                const docs = await readRerankDocuments(session, input, op => bridge.call(sid, token, op));
                                signal.throwIfAborted();
                                return await service(method, [input, docs], signal);
                            }
                            return await dataOperation(
                                session,
                                method,
                                args,
                                op => bridge.connectionCall(sid, token, op),
                                op => bridge.call(sid, token, op),
                            );
                        } finally {
                            signal.removeEventListener('abort', abort);
                        }
                    } finally {
                        binding.trace?.({ kind: 'operation', requestId: id, method, durationMs: Date.now() - began });
                    }
                },
            });
            bytes += Buffer.byteLength(JSON.stringify(result));
            return result;
        } catch (error) {
            if (error instanceof Error && /^[A-Z_]{2,64}$/.test(error.message)) code = error.message;
            else code = 'BACKEND_EXECUTION';
            throw Error(code);
        } finally {
            controllers.delete(id);
            controller.abort();
            await binding.audit?.({ requestId: id, method: call.method, durationMs: Date.now() - start, bytes, code });
        }
    };
}
