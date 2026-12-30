import type { ReportBackgroundBridge } from '@dory/shared/types/report-background';
import type { ConnectionImportBridge } from '@dory/shared/types/connection-import';
import type { DesktopDevBridge } from '@dory/app-host/dev-services';
import type { DesktopAppsBridge, AppEvent, DevEvent } from '@getdory/app-protocol';
import { contextBridge, ipcRenderer } from 'electron';

ipcRenderer.send('log:renderer', 'info', '[preload] loaded');

contextBridge.exposeInMainWorld('reportBackground', ((action) => ipcRenderer.invoke('report-background', action)) satisfies ReportBackgroundBridge);

contextBridge.exposeInMainWorld('electron', {
    ...(['darwin', 'win32'].includes(process.platform) && {
        connectionImport: {
            openProject: () => ipcRenderer.invoke('connection-import', 'openProject'),
            discover: () => ipcRenderer.invoke('connection-import', 'discover'),
            chooseLocation: (id, source, file) => ipcRenderer.invoke('connection-import', 'chooseLocation', id, source, file),
            preview: (id, sources) => ipcRenderer.invoke('connection-import', 'preview', id, sources),
            chooseFile: (session, id, field) => ipcRenderer.invoke('connection-import', 'chooseFile', session, id, field),
            commit: (id, decisions, include) => ipcRenderer.invoke('connection-import', 'commit', id, decisions, include),
            cancel: id => ipcRenderer.invoke('connection-import', 'cancel', id),
        } satisfies ConnectionImportBridge,
    }),
    platform: process.platform,
    isPackaged: process.env.NODE_ENV === 'production' || process.env.ELECTRON_IS_PACKAGED === 'true',
    selectSqliteFile: () => ipcRenderer.invoke('filesystem:select-sqlite-file') as Promise<string | null>,
    selectDatabaseDirectory: () => ipcRenderer.invoke('filesystem:select-database-directory') as Promise<string | null>,
    selectLocalFile: (extensions?: readonly string[]) => ipcRenderer.invoke('filesystem:select-local-file', extensions) as Promise<string | null>,
    selectLocalFiles: (extensions: readonly string[]) => ipcRenderer.invoke('filesystem:select-local-file', extensions, true) as Promise<string[]>,
});

// The main process can deliver a cold-start link before React hydrates.
let pendingAuthCallback: string | null = null;
let authCallback: ((url: string) => void) | null = null;
ipcRenderer.on('auth:callback', (_event, url: string) => {
    if (authCallback) authCallback(url);
    else pendingAuthCallback = url;
});

contextBridge.exposeInMainWorld('authBridge', {
    openExternal: (url: string) => ipcRenderer.invoke('auth:openExternal', url),
    onCallback: (callback: (url: string) => void) => {
        authCallback = callback;
        if (pendingAuthCallback) {
            const url = pendingAuthCallback;
            pendingAuthCallback = null;
            callback(url);
        }
        return () => {
            if (authCallback === callback) authCallback = null;
        };
    },
});

contextBridge.exposeInMainWorld('themeBridge', {
    getTheme: () => ipcRenderer.invoke('theme:get'),
    setTheme: (theme: 'light' | 'dark' | 'system') => ipcRenderer.invoke('theme:set', theme),
    onThemeChanged: (callback: (theme: 'light' | 'dark' | 'system') => void) => {
        const listener = (_event: unknown, theme: 'light' | 'dark' | 'system') => {
            callback(theme);
        };
        ipcRenderer.on('theme:changed', listener);
        return () => ipcRenderer.removeListener('theme:changed', listener);
    },
});

contextBridge.exposeInMainWorld('localeBridge', {
    getLocale: () => ipcRenderer.invoke('locale:get') as Promise<'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES'>,
    setLocale: (locale: 'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES') => ipcRenderer.invoke('locale:set', locale) as Promise<'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES'>,
    onLocaleChanged: (callback: (locale: 'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES') => void) => {
        const listener = (_event: unknown, locale: 'en-US' | 'zh-CN' | 'ja-JP' | 'es-ES') => {
            callback(locale);
        };
        ipcRenderer.on('locale:changed', listener);
        return () => ipcRenderer.removeListener('locale:changed', listener);
    },
});

contextBridge.exposeInMainWorld('mcpBridge', {
    getState: (userId?: string) => ipcRenderer.invoke('mcp:get-state', userId) as Promise<{ enabled: boolean; running: boolean; endpoint: string; error: string | null }>,
    start: (desktopGrant: string, userId: string) =>
        ipcRenderer.invoke('mcp:start', desktopGrant, userId) as Promise<{ enabled: boolean; running: boolean; endpoint: string; error: string | null }>,
    stop: (userId?: string) => ipcRenderer.invoke('mcp:stop', userId) as Promise<{ enabled: boolean; running: boolean; endpoint: string; error: string | null }>,
    stopActive: () => ipcRenderer.invoke('mcp:stop-active') as Promise<{ enabled: boolean; running: boolean; endpoint: string; error: string | null }>,
});

contextBridge.exposeInMainWorld('updateBridge', {
    getState: () => ipcRenderer.invoke('updater:get-state') as Promise<{ readyToInstall: boolean; version: string | null }>,
    restartAndInstall: () => ipcRenderer.invoke('updater:restart-and-install') as Promise<boolean>,
    onStateChanged: (callback: (state: { readyToInstall: boolean; version: string | null }) => void) => {
        const listener = (_event: unknown, state: { readyToInstall: boolean; version: string | null }) => {
            callback(state);
        };
        ipcRenderer.on('updater:state', listener);
        return () => ipcRenderer.removeListener('updater:state', listener);
    },
});

contextBridge.exposeInMainWorld('logBridge', {
    log: (level: 'info' | 'warn' | 'error', ...args: unknown[]) => {
        ipcRenderer.send('log:renderer', level, ...args);
    },
});

if (process.isMainFrame) {
    contextBridge.exposeInMainWorld('chatLinkBridge', {
        open: (url: string, target: 'preview' | 'external') => ipcRenderer.invoke('chat-link:open', url, target),
    });

    type Operations = Required<Omit<DesktopAppsBridge, 'onEvent'>>;
    function backend(channel: string): NonNullable<DesktopAppsBridge['backendCall']> {
        return async (sid, id, call, onEvent) => {
            const listener = async (_: Electron.IpcRendererEvent, request: string, frame: import('@getdory/app-protocol').BackendEvent, ack: string) => {
                if (request !== id) return;
                try {
                    await onEvent?.(frame);
                    ipcRenderer.send(ack);
                } catch {
                    await ipcRenderer.invoke(channel, 'cancel', sid, id);
                }
            };
            ipcRenderer.on('apps:backend:event', listener);
            try {
                const reply = await ipcRenderer.invoke(channel, 'backendCall', sid, id, call);
                if (reply.error) throw Error(reply.error);
                return reply.result;
            } finally {
                ipcRenderer.removeListener('apps:backend:event', listener);
            }
        };
    }
    async function request<K extends keyof Operations>(method: K, ...args: Parameters<Operations[K]>): Promise<Awaited<ReturnType<Operations[K]>>> {
        const reply = await ipcRenderer.invoke('apps:request', method, ...args);
        if (reply.error) throw new Error(reply.error);
        return reply.result;
    }
    const bridge: DesktopAppsBridge = {
        backendCall: backend('apps:request'),
        backendManage: (...args) => request('backendManage', ...args),
        list: () => request('list'),
        catalog: () => request('catalog'),
        catalogSnapshot: mode => request('catalogSnapshot', mode),
        catalogScreenshot: input => request('catalogScreenshot', input),
        catalogMedia: (revision, force) => request('catalogMedia', revision, force),
        manage: (...args) => request('manage', ...args),
        pickImport: (...args) => request('pickImport', ...args),
        approveImport: (...args) => request('approveImport', ...args),
        cancelImport: (...args) => request('cancelImport', ...args),
        setNativeTrust: (...args) => request('setNativeTrust', ...args),
        saveResultFile: (...args) => request('saveResultFile', ...args),
        revealResultFile: (...args) => request('revealResultFile', ...args),
        chooseDirectory: () => request('chooseDirectory'),
        testConnection: (...args) => request('testConnection', ...args),
        saveConnection: input => request('saveConnection', input),
        removeConnection: id => request('removeConnection', id),
        openExtension: (...args) => request('openExtension', ...args),
        connectionCall: (...args) => request('connectionCall', ...args),
        openStandalone: (...args) => request('openStandalone', ...args),
        open: (...args) => request('open', ...args),
        call: (...args) => request('call', ...args),
        cancel: (...args) => request('cancel', ...args),
        close: id => request('close', id),
        attestSnapshotSource: (...args) => request('attestSnapshotSource', ...args),
        getState: (...args) => request('getState', ...args),
        setState: (...args) => request('setState', ...args),
        onEvent(callback) {
            const listener = (_: Electron.IpcRendererEvent, event: AppEvent) => callback(event);
            ipcRenderer.on('apps:event', listener);
            return () => ipcRenderer.removeListener('apps:event', listener);
        },
    };
    contextBridge.exposeInMainWorld('doryApps', bridge);
    type DevOperations = Required<Omit<DesktopDevBridge, 'onEvent'>>;
    async function dev<K extends keyof DevOperations>(method: K, ...args: Parameters<DevOperations[K]>): Promise<Awaited<ReturnType<DevOperations[K]>>> {
        const reply = await ipcRenderer.invoke('apps:dev', method, ...args);
        if (reply.error) throw new Error(reply.error);
        return reply.result;
    }
    const debug: DesktopDevBridge = {
        backendCall: backend('apps:dev'),
        backendManage: (...args) => dev('backendManage', ...args),
        list: (...args) => dev('list', ...args),
        approve: (...args) => dev('approve', ...args),
        open: (...args) => dev('open', ...args),
        configure: (...args) => dev('configure', ...args),
        stop: (...args) => dev('stop', ...args),
        browser: (...args) => dev('browser', ...args),
        restartDriver: (...args) => dev('restartDriver', ...args),
        storage: (...args) => dev('storage', ...args),
        developmentService: (...args) => dev('developmentService', ...args),
        clearStorage: (...args) => dev('clearStorage', ...args),
        getState: (...args) => dev('getState', ...args),
        setState: (...args) => dev('setState', ...args),
        call: (...args) => dev('call', ...args),
        connectionCall: (...args) => dev('connectionCall', ...args),
        cancel: (...args) => dev('cancel', ...args),
        close: (...args) => dev('close', ...args),
        onEvent(callback) {
            const listener = (_: Electron.IpcRendererEvent, event: DevEvent) => callback(event);
            ipcRenderer.on('apps:dev-event', listener);
            return () => ipcRenderer.removeListener('apps:dev-event', listener);
        },
    };
    contextBridge.exposeInMainWorld('doryAppDev', debug);
}
