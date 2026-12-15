import type { DesktopAppsBridge, AppEvent } from '@dory/app-protocol';
import { contextBridge, ipcRenderer } from 'electron';

ipcRenderer.send('log:renderer', 'info', '[preload] loaded');

contextBridge.exposeInMainWorld('electron', {
    platform: process.platform,
    isPackaged: process.env.NODE_ENV === 'production' || process.env.ELECTRON_IS_PACKAGED === 'true',
    selectSqliteFile: () => ipcRenderer.invoke('filesystem:select-sqlite-file') as Promise<string | null>,
    selectDatabaseDirectory: () => ipcRenderer.invoke('filesystem:select-database-directory') as Promise<string | null>,
    selectLocalFile: () => ipcRenderer.invoke('filesystem:select-local-file') as Promise<string | null>,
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
    start: (desktopGrant: string, userId: string) => ipcRenderer.invoke('mcp:start', desktopGrant, userId) as Promise<{ enabled: boolean; running: boolean; endpoint: string; error: string | null }>,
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
    type Operations = Omit<DesktopAppsBridge, 'onEvent'>;
    async function request<K extends keyof Operations>(method: K, ...args: Parameters<Operations[K]>): Promise<Awaited<ReturnType<Operations[K]>>> {
        const reply = await ipcRenderer.invoke('apps:request', method, ...args);
        if (reply.error) throw new Error(reply.error);
        return reply.result;
    }
    const bridge: DesktopAppsBridge = {
        list: () => request('list'),
        catalog: () => request('catalog'),
        catalogMedia: () => request('catalogMedia'),
        manage: (...args) => request('manage', ...args),
        chooseDirectory: () => request('chooseDirectory'),
        testConnection: (...args) => request('testConnection', ...args),
        saveConnection: input => request('saveConnection', input),
        removeConnection: id => request('removeConnection', id),
        open: id => request('open', id),
        call: (...args) => request('call', ...args),
        cancel: (...args) => request('cancel', ...args),
        close: id => request('close', id),
        getState: (...args) => request('getState', ...args),
        setState: (...args) => request('setState', ...args),
        onEvent(callback) {
            const listener = (_: Electron.IpcRendererEvent, event: AppEvent) => callback(event);
            ipcRenderer.on('apps:event', listener);
            return () => ipcRenderer.removeListener('apps:event', listener);
        },
    };
    contextBridge.exposeInMainWorld('doryApps', bridge);
}
