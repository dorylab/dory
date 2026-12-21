import type {
    RemoteValues,
    RemoteNetwork,
    AppsClient,
    AppEvent,
    DirectoryAssignment,
    DirectoryOverview,
    DirectorySelection,
    LocalCandidate,
    LocalImportKind,
} from '@getdory/app-protocol';
import { importFiles, uploadBatches } from './import-upload';

export type AppPreview = { id: string; name: string; driverId: string; viewId: string; icon?: string };

export interface ServerAppsClient extends AppsClient {
    readonly platformAdmin: boolean;
    uploadImport(kind: LocalImportKind, files: File[], signal: AbortSignal, onProgress: (percent: number) => void): Promise<LocalCandidate>;
    preview(organizationId: string): Promise<AppPreview[]>;
    directories(appId: string): Promise<DirectorySelection[]>;
    overview(): Promise<DirectoryOverview>;
    testRemote(appId: string, remote: RemoteValues, network?: RemoteNetwork): Promise<void>;
    assignRemote(input: Omit<DirectoryAssignment, 'handle'> & { handle?: string; remote?: RemoteValues; network?: RemoteNetwork }): Promise<void>;
    assign(input: DirectoryAssignment): Promise<void>;
    probe(token: string, success: boolean): Promise<void>;
}

export function serverAppsClient(organizationId: string, userId: string, platformAdmin: boolean): ServerAppsClient {
    // Keep writes ordered across frame unmounts and wait before reading or
    // closing the same session. Only in-flight operations are retained.
    const writes = new Map<string, Promise<void>>();
    const inflight = new Map<string, AbortController>();
    const events = new Set<(event: AppEvent) => void>();
    async function post<T>(resource: string, action: string | Blob, params: object = {}, signal?: AbortSignal, remoteSql = false): Promise<T> {
        const [response, envelope] = await fetch('/api/apps' + resource, {
            method: 'POST',
            headers: { 'content-type': typeof action === 'string' ? 'application/json' : action.type, 'x-dory-organization-id': organizationId, 'x-dory-user-id': userId },
            credentials: 'same-origin',
            redirect: 'error',
            signal,
            body: typeof action === 'string' ? JSON.stringify({ action, ...params }) : action,
        })
            .then(async response => [response, await response.json()] as const)
            .catch(error => {
                if (remoteSql) throw Error('SQL_OUTCOME_UNKNOWN');
                throw error;
            });
        if (remoteSql && (!envelope || typeof envelope !== 'object' || (!('result' in envelope) && !envelope.error) || envelope.error === 'APP_HOST_UNAVAILABLE'))
            throw Error('SQL_OUTCOME_UNKNOWN');
        if (!response.ok || envelope.error) {
            const reason = typeof envelope.error === 'string' ? envelope.error : 'DRIVER_UNAVAILABLE';
            if (
                'sessionId' in params &&
                typeof params.sessionId === 'string' &&
                !(reason === 'FORBIDDEN' && resource === '/extensions') &&
                ['UNAUTHORIZED', 'FORBIDDEN', 'SESSION_CLOSED', 'INVALID_DIRECTORY', 'APP_MISSING', 'APP_DISABLED', 'DRIVER_CRASHED', 'APP_HOST_UNAVAILABLE'].includes(reason)
            ) {
                for (const listener of events) listener({ type: 'closed', sessionId: params.sessionId, reason });
            }
            throw new Error(reason);
        }
        return envelope.result;
    }
    return {
        platformAdmin,
        async backendManage(appId, connectionId, input) {
            const response = await fetch('/api/apps/backend/manage', {
                method: 'POST',
                credentials: 'same-origin',
                redirect: 'error',
                headers: { 'content-type': 'application/json', 'x-dory-organization-id': organizationId, 'x-dory-user-id': userId },
                body: JSON.stringify({ appId, connectionId, input }),
            });
            const envelope = await response.json();
            if (!response.ok || envelope.error) throw Error(envelope.error ?? 'FORBIDDEN');
            return envelope.result;
        },
        async backendCall(sessionId, requestId, call, onEvent) {
            const key = sessionId + ':' + requestId;
            const controller = new AbortController();
            inflight.set(key, controller);
            try {
                const response = await fetch('/api/apps/backend', {
                    method: 'POST',
                    credentials: 'same-origin',
                    redirect: 'error',
                    signal: controller.signal,
                    headers: { 'content-type': 'application/json', 'x-dory-organization-id': organizationId, 'x-dory-user-id': userId },
                    body: JSON.stringify({ sessionId, requestId, call }),
                });
                if (!response.ok || !response.body) throw Error('FORBIDDEN');
                const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
                let buffer = '';
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) throw Error('SESSION_CLOSED');
                    buffer += value;
                    let n;
                    while ((n = buffer.indexOf('\n')) >= 0) {
                        const frame = JSON.parse(buffer.slice(0, n));
                        buffer = buffer.slice(n + 1);
                        if (frame.error) throw Error(frame.error);
                        if (frame.event) await onEvent?.(frame.event);
                        else return frame.result;
                    }
                }
            } finally {
                inflight.delete(key);
                controller.abort();
            }
        },
        list: () => post('', 'list'),
        catalog: () => post('/catalog', 'catalog'),
        catalogSnapshot: mode => post('/catalog', 'catalogSnapshot', { mode }),
        catalogScreenshot: input => post('/catalog', 'catalogScreenshot', { input }),
        catalogMedia: (revision, force) => post('/catalog', 'catalogMedia', { revision, force }),
        manage: (action, appId, nativeApproved) => post('/manage', action, { appId, nativeApproved }),
        async uploadImport(kind, files, signal, onProgress) {
            if (!platformAdmin) throw Error('FORBIDDEN');
            signal.throwIfAborted();
            const entries = importFiles(kind, files);
            const total = entries.reduce((sum, entry) => sum + entry.file.size, 0);
            const token = await post<string>('/imports', 'startImport', { kind });
            try {
                let sent = 0;
                for (const { body, size } of uploadBatches(token, entries)) {
                    signal.throwIfAborted();
                    await post('/imports', body, {}, signal);
                    sent += size;
                    onProgress(total ? Math.floor((100 * sent) / total) : 100);
                }
                signal.throwIfAborted();
                const candidate = await post<LocalCandidate>('/imports', 'prepareImport', { token }, signal);
                signal.throwIfAborted();
                return candidate;
            } catch (err) {
                await post('/imports', 'cancelImport', { token }).catch(() => {});
                throw err;
            }
        },
        approveImport: (token, nativeApproved) => post('/imports', 'approveImport', { token, nativeApproved }),
        cancelImport: token => post('/imports', 'cancelImport', { token }),
        setNativeTrust: enabled => post('/imports', 'setNativeTrust', { enabled }),
        probe: (token, success) => post('/manage', 'probe', { token, success }),
        preview: organizationId => post('/connections', 'preview', { organizationId }),
        directories: appId => post('/directories', 'list', { appId }),
        overview: () => post('/directories', 'admin'),
        testRemote: (appId, remote, network) => post('/directories', 'testRemote', { appId, remote, network }),
        assignRemote: input => post('/directories', 'assignRemote', input),
        assign: input => post('/directories', 'assign', input),
        chooseDirectory: async () => {
            throw new Error('DIRECTORY_DENIED');
        },
        testConnection: (appId, handle, id) => post('/connections', 'testConnection', { appId, handle, id }),
        saveConnection: input => post('/connections', 'saveConnection', { input }),
        removeConnection: id => post('/connections', 'removeConnection', { id }),
        openExtension: (connectionId, appId, viewId) => post('/extensions', 'open', { connectionId, appId, viewId }),
        connectionCall: (sessionId, requestId, call) => post('/extensions', 'call', { sessionId, requestId, call }),
        open: (id, viewId) => post('/sessions', 'open', { id, viewId }),
        call: (sessionId, requestId, call) => post('/sessions', 'call', { sessionId, requestId, call }, undefined, call.method === 'executeSql'),
        cancel: async (sessionId, requestId) => {
            const pending = inflight.get(sessionId + ':' + requestId);
            if (pending) return pending.abort();
            await post(sessionId.startsWith('ext_') ? '/extensions' : '/sessions', 'cancel', { sessionId, requestId });
        },
        async close(sessionId) {
            for (const [key, ctrl] of inflight) if (key.startsWith(sessionId + ':')) ctrl.abort();
            await writes.get(sessionId)?.catch(() => {});
            return post<void>(sessionId.startsWith('ext_') ? '/extensions' : '/sessions', 'close', { sessionId });
        },
        async getState(sessionId, viewId) {
            await writes.get(sessionId);
            return post<Record<string, unknown>>('/state', 'getState', { sessionId, viewId });
        },
        setState(sessionId, viewId, state) {
            const previous = writes.get(sessionId) ?? Promise.resolve();
            const save = previous.catch(() => {}).then(() => post<void>('/state', 'setState', { sessionId, viewId, state }));
            writes.set(sessionId, save);
            return save.finally(() => {
                if (writes.get(sessionId) === save) writes.delete(sessionId);
            });
        },
        onEvent(listener) {
            events.add(listener);
            return () => {
                events.delete(listener);
            };
        },
    };
}
