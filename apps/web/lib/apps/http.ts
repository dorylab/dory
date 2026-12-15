import type { AppsClient, AppEvent, DirectoryAssignment, DirectoryOverview, DirectorySelection } from '@getdory/app-protocol';

export type AppPreview = { id: string; name: string; driverId: string; viewId: string; icon?: string };

export interface ServerAppsClient extends AppsClient {
    readonly platformAdmin: boolean;
    preview(organizationId: string): Promise<AppPreview[]>;
    directories(appId: string): Promise<DirectorySelection[]>;
    overview(): Promise<DirectoryOverview>;
    assign(input: DirectoryAssignment): Promise<void>;
    probe(token: string, success: boolean): Promise<void>;
}

export function serverAppsClient(organizationId: string, userId: string, platformAdmin: boolean): ServerAppsClient {
    // Keep writes ordered across frame unmounts and wait before reading or
    // closing the same session. Only in-flight operations are retained.
    const writes = new Map<string, Promise<void>>();
    const events = new Set<(event: AppEvent) => void>();
    async function post<T>(resource: string, action: string, params: object = {}): Promise<T> {
        const response = await fetch('/api/apps' + resource, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dory-organization-id': organizationId, 'x-dory-user-id': userId },
            credentials: 'same-origin',
            redirect: 'error',
            body: JSON.stringify({ action, ...params }),
        });
        const envelope = await response.json();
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
        list: () => post('', 'list'),
        catalog: () => post('/catalog', 'catalog'),
        catalogMedia: () => post('/catalog', 'catalogMedia'),
        manage: (action, appId) => post('/manage', action, { appId }),
        probe: (token, success) => post('/manage', 'probe', { token, success }),
        preview: organizationId => post('/connections', 'preview', { organizationId }),
        directories: appId => post('/directories', 'list', { appId }),
        overview: () => post('/directories', 'admin'),
        assign: input => post('/directories', 'assign', input),
        chooseDirectory: async () => {
            throw new Error('DIRECTORY_DENIED');
        },
        testConnection: (appId, handle) => post('/connections', 'testConnection', { appId, handle }),
        saveConnection: input => post('/connections', 'saveConnection', { input }),
        removeConnection: id => post('/connections', 'removeConnection', { id }),
        openExtension: (connectionId, appId, viewId) => post('/extensions', 'open', { connectionId, appId, viewId }),
        connectionCall: (sessionId, requestId, call) => post('/extensions', 'call', { sessionId, requestId, call }),
        open: id => post('/sessions', 'open', { id }),
        call: (sessionId, requestId, call) => post('/sessions', 'call', { sessionId, requestId, call }),
        cancel: (sessionId, requestId) => post(sessionId.startsWith('ext_') ? '/extensions' : '/sessions', 'cancel', { sessionId, requestId }),
        async close(sessionId) {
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
