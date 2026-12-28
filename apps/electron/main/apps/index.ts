import { backendHealth, loadBundle } from '@dory/app-host/backend';
import { backendInvoker, initBackend, serviceProxy } from './backend.js';
import { attestSource } from '@dory/app-host/snapshot-source';
import { storageProfiles } from '@dory/app-host/storage';
import { DesktopAppStore, profileKey } from '@dory/database/desktop-apps';
import {
    appId,
    authorizeCall,
    canOpenSessionView,
    supportsStandalone,
    type PluginConnection,
    resultFileSchema,
    checkedRemoteConnection,
    type RemoteConnectionConfig,
    type RemoteNetwork,
    remoteFieldsOf,
    type RemoteValues,
    grantedDriverFeatures,
    hasSnapshotConsole,
    isRemoteConsolePage,
    viewStateSchema,
    extensionRequest,
    remotePassword,
    type RemoteDraft,
    type RemoteCredentials,
    type RemoteLocation,
    type ExtensionRequest,
    type Manifest,
    type AppEvent,
    type AppSession,
    type DesktopAppsBridge,
    type DesktopDevBridge,
    type SaveConnection,
} from '@getdory/app-protocol';
import { app, safeStorage, dialog, shell, ipcMain, net, session, type IpcMainInvokeEvent, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { AppManager } from './manager/index.js';
import { fetchScreenshot } from './screenshot.js';
import type { Trust } from './manager/catalog.js';
import { DriverRuntime } from './runtime/index.js';
import { studioRequest, readStudio, verifyStudio, isStudio, studioSource, supportsStudioWrites } from '@dory/app-host/studio-agent';
import { lanceInput, readLance, studioId } from '@dory/app-host/lance-agent';
import { errorCode } from '@dory/app-host/runtime/wire';
import { CollectionBrowser, confirmAccess } from './collection-browser.js';
import { DevelopmentHost, type Grant } from './development.js';
import { AppResources } from './protocol.js';

type Scope = {
    userId: string;
    loginId: string;
    organizationId: string;
    slug?: string;
    read: boolean;
    sqlRead: boolean;
    sqlWrite: boolean;
    create: boolean;
    edit: boolean;
    manage: boolean;
    remove: boolean;
};
type Binding = { page?: string; savedFile?: string; controllers: Map<string, AbortController>; session: AppSession; release: () => void; expires: number };
type Method = Exclude<keyof DesktopAppsBridge, 'onEvent'>;
type Host = {
    root: string;
    window: () => BrowserWindow | null;
    url: () => Promise<string>;
    runtimeSecret: () => string | undefined;
};
type Selection = { directory: string; expires: number };
const publicErrors = new Set([
    'AI_MODEL_UNAVAILABLE',
    'AI_TIMEOUT',
    'AI_SERVICE_UNAVAILABLE',
    'AI_DIMENSION_MISMATCH',
    'INVALID_AI_RESPONSE',
    'RERANK_TEXT_MISSING',
    'AI_CONSENT_REQUIRED',
    'FILE_EXISTS',
    'INVALID_RESULT_TYPE',
    'SAVE_FAILED',
    'NATIVE_TRUST_REQUIRED',
    'IMPORT_EXPIRED',
    'LOCAL_BUILD_REQUIRED',
    'LOCAL_ID_REQUIRED',
    'NEWER_VERSION_REQUIRED',
    'INVALID_INPUT',
    'INVALID_OUTPUT',
    'BACKEND_OPERATION_LIMIT',
    'BACKEND_EXECUTION',
    'BACKEND_CRASHED',
    'BACKEND_TIMEOUT',
    'QUOTA_EXCEEDED',
    'INVALID_BACKEND',
    'SERVICE_UNAVAILABLE',
    'CREDENTIALS_UNAVAILABLE',
    'INVALID_REQUEST',
    'CONFLICT',
    'APP_INVALID_MAPPING',
    'APP_QUERY_TOO_LARGE',
    'APP_EXPRESSION_UNSUPPORTED',
    'UNSUPPORTED_CAPABILITY',
    'QUERY_TIMEOUT',
    'INVALID_FIELD',
    'CATALOG_UNAVAILABLE',
    'VERIFICATION_FAILED',
    'INCOMPATIBLE',
    'APP_DISABLED',
    'APP_MISSING',
    'APP_BUSY',
    'APP_HEALTH_FAILED',
    'APP_INSTALL_FAILED',
    'APP_INSTALL_TIMEOUT',
    'CONNECTION_MISSING',
]);
const ensure = (ok: unknown, code = 'FORBIDDEN') => {
    if (!ok) throw new Error(code);
};
const lifetime = 30 * 60 * 1000;
function contextKey(scope: Scope) {
    return JSON.stringify([scope.userId, scope.organizationId, scope.loginId, scope.read, scope.sqlRead, scope.sqlWrite, scope.edit]);
}

export function registerApps(host: Host) {
    initBackend();
    const trust = JSON.parse(readFileSync(fileURLToPath(new URL('./trust.json', import.meta.url)), 'utf8')) as Trust;
    const resources = new AppResources();
    resources.register();
    const browser = new CollectionBrowser((identity, site, signal) => confirmAccess(host.window(), identity, site, signal));
    const development = new DevelopmentHost(resources, event => host.window()?.webContents.send('apps:dev-event', event), browser);
    const managers = new Map<string, Promise<AppManager>>();
    const sessions = new Map<string, Binding>();
    const selections = new Map<string, Selection>();
    let activeKey = '';
    let generation = 0;
    const notify = (event: AppEvent) => host.window()?.webContents.send('apps:event', event);
    function revoke(id: string, reason?: string) {
        const target = sessions.get(id);
        if (!target) return;
        sessions.delete(id);
        browser.revoke(id);
        for (const controller of target.controllers.values()) controller.abort();
        target.release();
        if (reason) notify({ type: 'closed', sessionId: id, reason });
    }
    const drivers = new DriverRuntime(revoke);
    function close(id: string, reason?: string) {
        revoke(id, reason);
        return drivers.close(id).catch(() => {});
    }
    function reset() {
        generation++;
        activeKey = '';
        selections.clear();
        development.reset();
        for (const id of sessions.keys()) void close(id, 'SESSION_CLOSED');
    }
    app.once('before-quit', () => {
        reset();
        development.shutdown();
        void drivers.stop();
    });
    session.defaultSession.cookies.on('changed', (_event, cookie, _cause, removed) => {
        if (removed && (cookie.name.endsWith('better-auth.session_token') || cookie.name === 'dory.desktop_session_token')) {
            development.shutdown();
            reset();
        }
    });
    const timer = setInterval(() => {
        development.expire();
        for (const [id, item] of sessions) if (item.expires <= Date.now()) void close(id, 'SESSION_CLOSED');
        for (const [id, item] of selections) if (item.expires <= Date.now()) selections.delete(id);
    }, 60000);
    timer.unref();

    const getManager = (user: string) => {
        let manager = managers.get(user);
        if (!manager) {
            const instance = new AppManager(path.join(host.root, 'profiles', profileKey(user)), {
                trust,
                bundledCatalog: app.isPackaged ? async () => JSON.parse(await readFile(new URL('./catalog-snapshot.json', import.meta.url), 'utf8')) : undefined,
                fetchScreenshot,
                fetchAsset: (url, signal) => net.fetch(url, { signal, credentials: 'omit', cache: 'no-store' }),
                notify: event => {
                    if (activeKey && JSON.parse(activeKey)[0] === user) notify(event);
                },
                stop: id => {
                    for (const [sid, binding] of sessions) if (binding.session.manifest.id === id) revoke(sid, 'SESSION_CLOSED');
                    return drivers.stop(id);
                },
                health: async (root, manifest, check) => {
                    await backendHealth(root, manifest);
                    check();
                    await drivers.health(root, manifest);
                    check();
                    await resources.health(root, manifest);
                },
            });
            manager = instance
                .init()
                .then(() => instance)
                .catch(error => {
                    managers.delete(user);
                    throw error;
                });
            managers.set(user, manager);
        }
        return manager;
    };

    async function authorize(event: Pick<IpcMainInvokeEvent, 'senderFrame' | 'sender'>, debug = false) {
        const frame = event.senderFrame;
        ensure(frame && frame === event.sender.mainFrame && event.sender === host.window()?.webContents);
        const epoch = generation;
        const origin = new URL(await host.url()).origin;
        const page = new URL(frame!.url);
        ensure(page.origin === origin && ['localhost', '127.0.0.1'].includes(page.hostname));
        const secret = host.runtimeSecret();
        ensure(secret || !app.isPackaged);
        const response = await event.sender.session.fetch(origin + '/api/desktop/app-context' + (debug ? '?development=1' : ''), {
            credentials: 'include',
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
            headers: secret ? { 'x-dory-runtime-secret': secret } : {},
        });
        if (!response.ok) {
            // The installed-app API denies source-scoped roles. That separate
            // policy must not invalidate an authorized development preview.
            if (debug || response.status === 401) {
                development.shutdown();
                reset();
            } else {
                selections.clear();
                for (const id of sessions.keys()) void close(id, 'SESSION_CLOSED');
            }
            throw new Error('FORBIDDEN');
        }
        const access = (await response.json()) as Scope;
        const org = decodeURIComponent(page.pathname.split('/')[1] ?? '');
        ensure(access.userId && access.organizationId && (org === access.organizationId || org === access.slug));
        const current = new URL(event.sender.getURL());
        ensure(
            (epoch === generation || activeKey === contextKey(access)) &&
                event.senderFrame === event.sender.mainFrame &&
                current.origin === page.origin &&
                current.pathname === page.pathname,
            'SESSION_CLOSED',
        );
        if (activeKey !== contextKey(access)) {
            reset();
            activeKey = contextKey(access);
        }
        development.bind(activeKey);
        return access;
    }
    function selection(handle: string) {
        if (storageProfiles().some(s => s.handle === handle)) return 'store:' + handle;
        const item = selections.get(handle);
        if (!item || item.expires < Date.now()) throw new Error('INVALID_DIRECTORY');
        return item.directory;
    }

    function extensionForwarder(event: IpcMainInvokeEvent, user: Scope, check: () => void) {
        return async function forward<T>(
            request: ExtensionRequest | { action: 'validate'; sessionId: string; viewId: string },
            manifest?: Manifest,
            development?: Grant,
        ): Promise<T> {
            const secret = host.runtimeSecret();
            ensure(secret);
            const origin = new URL(await host.url()).origin;
            const response = await event.sender.session.fetch(origin + '/api/apps/extensions', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(40000),
                headers: { 'x-dory-runtime-secret': secret!, 'x-dory-user-id': user.userId, 'x-dory-organization-id': user.organizationId, 'content-type': 'application/json' },
                body: JSON.stringify({ ...(request.action === 'validate' ? request : extensionRequest.parse(request)), manifest, development }),
            });
            const reply = (await response.json()) as { result: T; error?: string };
            if (!response.ok || reply.error) throw new Error(reply.error ?? 'SESSION_CLOSED');
            check();
            return reply.result;
        };
    }

    async function operations(event: IpcMainInvokeEvent): Promise<Omit<DesktopAppsBridge, 'onEvent'>> {
        const user = await authorize(event);
        const current = generation;
        const check = () => ensure(current === generation && activeKey === contextKey(user), 'SESSION_CLOSED');
        const store = new DesktopAppStore(host.root, user.userId, user.organizationId);
        const manager = await getManager(user.userId);
        check();
        const forward = extensionForwarder(event, user, check);
        function extension(id: string) {
            const item = sessions.get(id);
            if (
                !user.read ||
                item?.session.manifest.type !== 'connection' ||
                item.expires < Date.now() ||
                manager.get(item.session.manifest.id).manifest.version !== item.session.manifest.version
            )
                throw new Error('SESSION_CLOSED');
            item.expires = Date.now() + lifetime;
            return item;
        }
        const active = (id: string) => {
            const item = sessions.get(id);
            if (!user.read || item?.session.manifest.type !== 'datasource' || item.expires < Date.now()) throw new Error('SESSION_CLOSED');
            const connection = item.session.connection;
            const installed = manager.get(connection.appId);
            ensure(
                installed.manifest.version === item.session.manifest.version &&
                    (item.session.standalone ? supportsStandalone(installed.manifest) : store.resolve(connection.id).connection.configVersion === connection.configVersion),
                'SESSION_CLOSED',
            );
            item.expires = Date.now() + lifetime;
            return item.session;
        };
        const state = (id: string, viewId: string, next?: Record<string, unknown>) => {
            const target = active(id);
            ensure(target.manifest.workspace.views.some(v => v.id === viewId && canOpenSessionView(v, target)));
            if (next !== undefined) ensure(viewStateSchema.safeParse(next).success, 'INVALID_REQUEST');
            return target.standalone ? store.standaloneState(target.manifest.id, viewId, next) : store.state(target.connection.id, viewId, next);
        };
        function binding(appId: string, location: RemoteLocation) {
            return JSON.stringify([user.userId, user.organizationId, appId, location.endpoint, location.username]);
        }
        function readPassword(entry: ReturnType<DesktopAppStore['resolve']>) {
            if (!safeStorage.isEncryptionAvailable() || !entry.remoteSecret || !entry.connection.remote) throw Error('CREDENTIALS_UNAVAILABLE');
            const [key, password] = JSON.parse(safeStorage.decryptString(Buffer.from(entry.remoteSecret, 'base64')));
            ensure(key === binding(entry.connection.appId, entry.connection.remote) && typeof password === 'string', 'CREDENTIALS_UNAVAILABLE');
            return password as string;
        }
        const test = async (id: string, config: string | RemoteDraft, remoteOrId?: RemoteValues | string, idToEdit?: string, network?: RemoteNetwork) => {
            ensure(user.read && (user.create || user.edit));
            const target = manager.get(id);
            const fields = remoteFieldsOf(target.manifest);
            const connectionId = typeof remoteOrId === 'string' ? remoteOrId : idToEdit;
            if (fields) ensure(safeStorage.isEncryptionAvailable(), 'CREDENTIALS_UNAVAILABLE');
            const previous = connectionId ? store.resolve(connectionId) : undefined;
            if (previous) ensure(user.edit && previous.connection.appId === id);
            const resolved = fields
                ? checkedRemoteConnection(target.manifest, remoteOrId, network)
                : typeof config === 'string'
                  ? selection(config)
                  : remotePassword(config, previous?.connection.remote, previous ? () => readPassword(previous) : undefined);
            await drivers.test(target.root, target.manifest, resolved);
            check();
            ensure(manager.get(id) === target, 'SESSION_CLOSED');
            return { target, resolved, version: previous?.connection.configVersion };
        };
        const closeConnection = async (id: string) => {
            for (const [sid, item] of sessions) if (item.session.connection.id === id) await close(sid, 'SESSION_CLOSED');
        };
        async function openDriver(connection: PluginConnection, config: string | RemoteConnectionConfig | RemoteCredentials, page: string | undefined, standalone: boolean) {
            const target = manager.get(connection.appId);
            const { manifest, root } = target;
            ensure(manifest.type === 'datasource' && manifest.driver.id === connection.driverId, 'DRIVER_INCOMPATIBLE');
            const sessionId = randomUUID();
            const features = await drivers.open(root, manifest, config, sessionId, '', user.sqlRead, user.sqlWrite);
            try {
                check();
                ensure(
                    manager.get(connection.appId) === target && (standalone || store.resolve(connection.id).connection.configVersion === connection.configVersion),
                    'SESSION_CLOSED',
                );
                const { origin, release } = resources.mount(root, manifest);
                const value: AppSession = {
                    standalone: standalone || undefined,
                    sessionId,
                    connection,
                    manifest,
                    icon: target.icon,
                    origin,
                    ...grantedDriverFeatures(features, user.sqlRead, user.sqlWrite),
                };
                if (standalone) {
                    const view = manifest.workspace.views.find(v => v.id === page);
                    if (!view || !canOpenSessionView(view, value)) {
                        release();
                        throw new Error('FORBIDDEN');
                    }
                }
                sessions.set(sessionId, { session: value, page, controllers: new Map(), release, expires: Date.now() + lifetime });
                return value;
            } catch (error) {
                await close(sessionId);
                throw error;
            }
        }
        const proxy = serviceProxy(event, user, host, check);
        const api: Omit<DesktopAppsBridge, 'onEvent'> = {
            async saveResultFile(sid, input) {
                ensure(active(sid).capabilities.includes('data.scan'));
                const secret = host.runtimeSecret();
                if (!secret) throw new Error('SAVE_FAILED');
                const parsed = resultFileSchema.parse(input);
                const ext = parsed.format;
                const base = parsed.result.name.replace(/[^\w\p{L}\p{N}-]/gu, '_');
                const { canceled, filePath } = await dialog.showSaveDialog(host.window()!, {
                    defaultPath: base + '.' + ext,
                    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
                    properties: ['createDirectory'],
                });
                if (canceled || !filePath) return null;
                await authorize(event);
                check();
                active(sid);
                const response = await event.sender.session.fetch(new URL(await host.url()).origin + '/api/desktop/app-results', {
                    method: 'POST',
                    credentials: 'include',
                    cache: 'no-store',
                    redirect: 'error',
                    headers: {
                        'x-dory-runtime-secret': secret,
                        'x-dory-user-id': user.userId,
                        'x-dory-organization-id': user.organizationId,
                        'content-type': 'application/json',
                    },
                    body: JSON.stringify({ destination: filePath, input: parsed }),
                });
                const reply = await response.json().catch(() => null);
                if (!response.ok || !reply?.ok) throw new Error(reply?.error ?? 'SAVE_FAILED');
                check();
                active(sid);
                sessions.get(sid)!.savedFile = filePath;
                return filePath;
            },
            async revealResultFile(sid) {
                active(sid);
                const file = sessions.get(sid)?.savedFile;
                if (file) shell.showItemInFolder(file);
            },
            async backendManage(id, connectionId, input) {
                const { manifest } = manager.get(id);
                ensure(user.read && manifest.backend && typeof connectionId === 'string' && connectionId.length);
                if (manifest.type === 'datasource') ensure(store.resolve(connectionId).connection.appId === manifest.id);
                if (
                    !input ||
                    typeof input !== 'object' ||
                    !('action' in input) ||
                    typeof input.action !== 'string' ||
                    ['uninstall', 'operation', 'audit', 'authorize'].includes(input.action)
                )
                    throw Error('FORBIDDEN');
                const result = await proxy(manifest, connectionId, input as { action: string });
                if (['allow', 'deny', 'bind', 'unbind', 'revoke', 'withdraw', 'grant', 'ai.revoke'].includes(input.action)) {
                    for (const { session, controllers } of sessions.values()) {
                        if (session.manifest.id === id) for (const controller of controllers.values()) controller.abort();
                    }
                }
                return result;
            },
            list: async () => ({
                nativeTrust: manager.nativeTrust,
                installed: manager.list(),
                jobs: manager.activeJobs(),
                connections: store.list(),
                storageProfiles: user.read && (user.create || user.edit) ? storageProfiles() : [],
                platform: process.platform,
                arch: process.arch,
                capabilities: {
                    runtime: 'desktop',
                    platform: process.platform,
                    arch: process.arch,
                    directoryMode: 'local',
                    canManageApps: user.manage,
                    canManageDirectories: false,
                    canBindDirectory: user.read && (user.create || user.edit),
                },
            }),
            catalog: async () => manager.catalog(),
            catalogSnapshot: mode => manager.catalogSnapshot(mode),
            catalogScreenshot: input => manager.catalogScreenshot(input),
            catalogMedia: (revision, force) => manager.catalogMedia(revision, force),
            pickImport: async kind => {
                ensure(user.manage);
                ensure(kind === 'folder' || kind === 'archive', 'INVALID_REQUEST');
                const result = await dialog.showOpenDialog(
                    host.window()!,
                    kind === 'folder' ? { properties: ['openDirectory'] } : { properties: ['openFile'], filters: [{ name: 'Dory App', extensions: ['doryapp'] }] },
                );
                check();
                if (result.canceled || !result.filePaths.length) return null;
                const candidate = await manager.review(manager.imports.pick(kind, result.filePaths[0], user), user);
                check();
                return candidate;
            },
            cancelImport: async token => {
                ensure(user.manage);
                await manager.imports.cancel(token, user);
            },
            approveImport: async (token, nativeApproved) => {
                ensure(user.manage);
                await manager.approveImport(token, nativeApproved, user, check);
            },
            setNativeTrust: async enabled => {
                ensure(user.manage);
                await manager.setNativeTrust(enabled);
            },
            manage: async (action, id, nativeApproved) => {
                ensure(user.manage);
                appId.parse(id);
                if (action === 'uninstall' && manager.list().some(item => item.manifest.id === id)) await proxy(undefined, '', { action: 'uninstall', appId: id });
                await manager.manage(action, id, nativeApproved, check);
            },
            chooseDirectory: async () => {
                ensure(user.create || user.edit);
                const result = await dialog.showOpenDialog(host.window()!, { properties: ['openDirectory'] });
                check();
                if (result.canceled || !result.filePaths.length) return null;
                const directory = await realpath(result.filePaths[0]);
                ensure((await stat(directory)).isDirectory(), 'INVALID_DIRECTORY');
                const handle = randomUUID();
                selections.set(handle, { directory, expires: Date.now() + 10 * 60 * 1000 });
                return { handle, label: path.basename(directory) };
            },
            testConnection: async (id, config, remoteOrId, network) => {
                await test(id, config, remoteOrId, undefined, network);
            },
            saveConnection: async (input: SaveConnection) => {
                ensure(input?.id ? user.edit : user.create);
                ensure(typeof input?.name === 'string' && input.name.trim() && input.name.length <= 120, 'INVALID_REQUEST');
                if ('metadataOnly' in input) {
                    ensure(input.metadataOnly === true && input.id && user.edit && user.read);
                    const target = manager.get(input.appId);
                    ensure(target.manifest.type === 'datasource', 'DRIVER_UNAVAILABLE');
                    check();
                    const record = store.updateMetadata(input);
                    await closeConnection(input.id);
                    notify({ type: 'changed' });
                    return record;
                }
                const { target, resolved, version } =
                    input.handle === undefined ? await test(input.appId, input.remote, input.id) : await test(input.appId, input.handle, input.remote, input.id, input.network);
                if (input.id) await closeConnection(input.id);
                check();
                if (target.manifest.type !== 'datasource' || manager.get(input.appId) !== target) throw new Error('DRIVER_UNAVAILABLE');
                const { driver, name } = target.manifest;
                const stored = () => {
                    if (typeof resolved === 'string') return resolved;
                    ensure(safeStorage.isEncryptionAvailable(), 'CREDENTIALS_UNAVAILABLE');
                    if ('remote' in resolved)
                        return {
                            sealed: safeStorage
                                .encryptString(JSON.stringify({ appId: input.appId, userId: user.userId, organizationId: user.organizationId, ...resolved }))
                                .toString('base64'),
                        };
                    const { password, ...location } = resolved;
                    const encrypted = safeStorage.encryptString(JSON.stringify([binding(input.appId, location), password])).toString('base64');
                    return { location, encrypted };
                };
                const record = store.save(
                    { appId: input.appId, appName: name, driverId: driver.id, name: input.name.trim(), environment: input.environment, tags: input.tags },
                    stored(),
                    input.id,
                    version,
                );
                if (input.handle) selections.delete(input.handle);
                notify({ type: 'changed' });
                return record;
            },
            removeConnection: async id => {
                ensure(user.remove);
                await closeConnection(id);
                check();
                store.remove(id);
                notify({ type: 'changed' });
            },
            openExtension: async (connectionId, appId, viewId) => {
                ensure(user.read);
                const target = manager.get(appId);
                ensure(target.manifest.type === 'connection');
                const session = await forward<AppSession>({ action: 'open', connectionId, appId, viewId }, target.manifest);
                ensure(manager.get(appId) === target && session.connection.id === connectionId && session.sessionId.startsWith('ext_'), 'SESSION_CLOSED');
                const { origin, release } = resources.mount(target.root, target.manifest);
                session.origin = origin;
                sessions.set(session.sessionId, {
                    session,
                    page: viewId,
                    controllers: new Map(),
                    expires: Date.now() + lifetime,
                    release: () => {
                        release();
                        void forward({ action: 'close', sessionId: session.sessionId }).catch(() => {});
                    },
                });
                return session;
            },
            connectionCall: async (sessionId, requestId, call) => {
                const item = extension(sessionId);
                try {
                    const result = await forward({ action: 'call', sessionId, requestId, call });
                    ensure(item === extension(sessionId), 'SESSION_CLOSED');
                    return result;
                } catch (e) {
                    if (e instanceof Error && ['SESSION_CLOSED', 'UNAUTHORIZED'].includes(e.message)) revoke(sessionId, 'SESSION_CLOSED');
                    throw e;
                }
            },
            openStandalone: async (id, page) => {
                ensure(user.read);
                const { manifest } = manager.get(appId.parse(id));
                if (manifest.type !== 'datasource' || !supportsStandalone(manifest) || !manifest.workspace.views.some(view => view.id === page)) throw new Error('FORBIDDEN');
                // A session identity for SDK and browser storage only. Never register it as a data source.
                const identity: PluginConnection = {
                    id: 'standalone_' + profileKey(JSON.stringify([user.userId, user.organizationId, id])),
                    appId: id,
                    driverId: manifest.driver.id,
                    name: manifest.name,
                    appName: manifest.name,
                    configVersion: 1,
                };
                return openDriver(identity, store.standaloneDirectory(id), page, true);
            },
            open: async (id, page) => {
                ensure(user.read);
                const entry = store.resolve(id);
                const { connection, directory, sealed } = entry;
                let config: string | RemoteConnectionConfig | RemoteCredentials;
                if (sealed) {
                    ensure(safeStorage.isEncryptionAvailable(), 'CREDENTIALS_UNAVAILABLE');
                    const data = JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64')));
                    ensure(data.appId === connection.appId && data.userId === user.userId && data.organizationId === user.organizationId);
                    config = checkedRemoteConnection(manager.get(connection.appId).manifest, data.remote, data.network);
                } else if (connection.remote) {
                    config = { ...connection.remote, password: readPassword(entry) };
                } else {
                    if (!directory) throw Error('INVALID_DIRECTORY');
                    config = directory;
                }
                return openDriver(connection, config, page, false);
            },
            call: async (id, request, call) => {
                const current = active(id);
                if (
                    current.manifest.type === 'datasource' &&
                    current.manifest.driver.browserSites &&
                    call.method === 'invoke' &&
                    (call.params.method === 'collectWithBrowser' || call.params.method === 'browserSession')
                ) {
                    const binding = sessions.get(id)!;
                    const authorized = authorizeCall(current, call);
                    if (
                        !current.methods.includes('browserSession') ||
                        !current.methods.includes('collectWithBrowser') ||
                        authorized.method !== 'invoke' ||
                        !current.capabilities.includes('data.scan') ||
                        !current.manifest.workspace.views.some(view => 'path' in view && view.id === binding.page) ||
                        !request ||
                        binding.controllers.has(request)
                    )
                        throw Error('FORBIDDEN');
                    const control = new AbortController();
                    binding.controllers.set(request, control);
                    try {
                        const identity = { userId: user.userId, organizationId: user.organizationId, appId: current.manifest.id, connectionId: current.connection.id };
                        const result = await browser.run(
                            identity,
                            id,
                            current.manifest.driver.browserSites,
                            authorized.params.method,
                            authorized.params.args,
                            control.signal,
                            context => {
                                check();
                                active(id);
                                return drivers.call(id, request, authorized, context);
                            },
                        );
                        check();
                        active(id);
                        return result;
                    } finally {
                        binding.controllers.delete(request);
                    }
                }
                const result = await drivers.call(id, request, call, isRemoteConsolePage(current, sessions.get(id)?.page));
                check();
                active(id);
                return result;
            },
            cancel: async (id, request) => {
                sessions.get(id)?.controllers.get(request)?.abort();
                if (id.startsWith('ext_')) {
                    extension(id);
                    return forward<void>({ action: 'cancel', sessionId: id, requestId: request });
                }
                active(id);
                drivers.cancel(id, request);
            },
            close: async id => close(id),
            attestSnapshotSource: async id => {
                const session = active(id);
                const secret = host.runtimeSecret();
                if (!secret || !user.sqlRead || !hasSnapshotConsole(session)) throw new Error('FORBIDDEN');
                return attestSource(secret, user, session.sessionId, session.connection);
            },
            getState: async (id, viewId) => state(id, viewId),
            setState: async (id, viewId, next) => {
                state(id, viewId, next);
            },
        };
        api.backendCall = backendInvoker(event, api, async (sid, page, requestId, procedure) => {
            const binding = sessions.get(sid);
            if (!binding || binding.page !== page) throw Error('SESSION_CLOSED');
            const current = () => (sid.startsWith('ext_') ? extension(sid).session : active(sid));
            const session = current();
            const { manifest, connection } = session;
            const app = manager.get(manifest.id);
            const methods = manifest.backend?.methods;
            if (!methods || !Object.prototype.hasOwnProperty.call(methods, procedure)) throw Error('FORBIDDEN');
            const spec = methods[procedure];
            let stamp: string | undefined;
            const checkBinding = async () => {
                check();
                ensure(current() === session && manager.get(manifest.id) === app, 'SESSION_CLOSED');
                const path = new URL(event.sender.getURL()).pathname.split('/').filter(Boolean).map(decodeURIComponent);
                ensure(path[path.length - 1] === page && path.includes(connection.id), 'FORBIDDEN');
                await authorize(event);
                if (manifest.type === 'connection') await forward({ action: 'validate', sessionId: sid, viewId: page });
                if (spec.services?.length || spec.permissions.some(p => p.startsWith('ai.')) || spec.permissions.includes('config.write')) {
                    const confirmed = await proxy(manifest, connection.id, { action: 'authorize', procedure, stamp });
                    if (typeof confirmed !== 'string') throw Error('FORBIDDEN');
                    stamp = confirmed;
                }
                check();
            };
            return {
                session,
                controllers: binding.controllers,
                scope: JSON.stringify([user.userId, manifest.id]),
                check: checkBinding,
                bundle: await loadBundle(app.root, manifest),
                service: (method, args, signal) => proxy(manifest, connection.id, { action: 'operation', requestId, method, args, procedure, stamp }, signal),
                audit: info => proxy(manifest, connection.id, { action: 'audit', ...info }),
            };
        });
        return api;
    }
    async function devOperations(event: IpcMainInvokeEvent) {
        const user = await authorize(event, true);
        ensure(user.read);
        const current = generation;
        const check = () => ensure(current === generation && activeKey === contextKey(user), 'SESSION_CLOSED');
        return development.api(extensionForwarder(event, user, check), check, user.edit, event, user.sqlRead, serviceProxy(event, user, host, check), user.sqlWrite, {
            userId: user.userId,
            organizationId: user.organizationId,
        });
    }
    type DevMethod = Exclude<keyof DesktopDevBridge, 'onEvent'>;
    async function invoke(event: IpcMainInvokeEvent, dev: boolean, method: Method | DevMethod, args: unknown[]) {
        try {
            const api = dev ? await devOperations(event) : await operations(event);
            if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(api, method)) throw new Error('INVALID_REQUEST');
            const fn = Reflect.get(api, method);
            if (typeof fn !== 'function') throw new Error('INVALID_REQUEST');
            return { result: await Reflect.apply(fn, api, args) };
        } catch (error) {
            const code = error instanceof Error ? error.message : '';
            return { error: publicErrors.has(code) ? code : errorCode(error) };
        }
    }
    ipcMain.handle('apps:request', (event, method: Method, ...args: unknown[]) => invoke(event, false, method, args));
    ipcMain.handle('apps:dev', (event, method: DevMethod, ...args: unknown[]) => invoke(event, true, method, args));
    async function readLanceAgent(userId: string, organizationId: string, value: unknown, signal: AbortSignal) {
        const sender = host.window()?.webContents;
        if (!sender || sender.isDestroyed()) throw Error('SESSION_CLOSED');
        const actor = { sender, senderFrame: sender.mainFrame };
        const input = lanceInput.parse(value);
        const user = await authorize(actor);
        ensure(user.read && user.userId === userId && user.organizationId === organizationId);
        const manager = await getManager(userId);
        const store = new DesktopAppStore(host.root, userId, organizationId);
        const connections = store.list().filter(c => c.appId === studioId && c.driverId === 'lancedb');
        if (input.operation === 'list_connections') {
            const available = connections.length && manager.get(studioId);
            return { data: { connections: available ? connections.map(c => ({ connectionId: c.id, name: c.name })) : [] } };
        }
        const id = input.connectionId;
        if (!id || !connections.some(c => c.id === id)) throw Error('FORBIDDEN');
        const { connection, directory } = store.resolve(id);
        if (!directory) throw Error('INVALID_DIRECTORY');
        const installed = manager.get(studioId);
        ensure(installed.manifest.type === 'datasource' && installed.manifest.driver.id === 'lancedb');
        const check = async () => {
            signal.throwIfAborted();
            ensure(
                contextKey(await authorize(actor)) === contextKey(user) &&
                    manager.get(studioId) === installed &&
                    store.resolve(id).connection.configVersion === connection.configVersion,
                'SESSION_CLOSED',
            );
            signal.throwIfAborted();
        };
        await check();
        const session = randomUUID();
        try {
            await drivers.open(installed.root, installed.manifest, directory, session, organizationId, false);
            const result = await readLance(input, async call => {
                await check();
                const request = randomUUID();
                const cancel = () => drivers.cancel(session, request);
                signal.addEventListener('abort', cancel, { once: true });
                try {
                    return await drivers.call(session, request, call);
                } finally {
                    signal.removeEventListener('abort', cancel);
                }
            });
            await check();
            return result;
        } finally {
            await drivers.close(session).catch(() => {});
        }
    }
    async function studioAgent(userId: string, organizationId: string, value: unknown, signal: AbortSignal) {
        const sender = host.window()?.webContents;
        if (!sender || sender.isDestroyed()) throw Error('SESSION_CLOSED');
        const actor = { sender, senderFrame: sender.mainFrame };
        const request = studioRequest.parse(value);
        const user = await authorize(actor);
        ensure(user.read && user.userId === userId && user.organizationId === organizationId);
        const manager = await getManager(userId);
        const store = new DesktopAppStore(host.root, userId, organizationId);
        const sources = store
            .list()
            .filter(isStudio)
            .flatMap(c => {
                const installed = manager.list().find(a => a.enabled && a.manifest.id === c.appId);
                return installed && installed.manifest.type === 'datasource' && installed.manifest.driver.id === c.driverId
                    ? [studioSource.parse({ ...c, type: c.driverId, version: installed.manifest.version, writable: supportsStudioWrites(installed.manifest.driver.work) })]
                    : [];
            });
        if (request.kind === 'sources') return { data: { sources } };
        const { input } = request;
        const source = sources.find(c => c.id === input.connectionId && c.type === input.driver);
        if (!source) throw Error('FORBIDDEN');
        const { connection, directory, sealed } = store.resolve(source.id);
        const installed = manager.get(connection.appId);
        let config: string | RemoteConnectionConfig;
        if (sealed) {
            ensure(safeStorage.isEncryptionAvailable(), 'CREDENTIALS_UNAVAILABLE');
            const data = JSON.parse(safeStorage.decryptString(Buffer.from(sealed, 'base64')));
            ensure(data.appId === connection.appId && data.userId === userId && data.organizationId === organizationId);
            config = checkedRemoteConnection(installed.manifest, data.remote, data.network);
        } else if (directory) config = directory;
        else throw Error('INVALID_DIRECTORY');
        const change = request.kind === 'change';
        if (request.kind !== 'read')
            ensure(
                source.writable &&
                    user.sqlRead &&
                    user.sqlWrite &&
                    request.source.id === source.id &&
                    request.source.version === source.version &&
                    request.source.configVersion === source.configVersion,
            );
        const check = async () => {
            signal.throwIfAborted();
            ensure(
                contextKey(await authorize(actor)) === contextKey(user) &&
                    manager.get(connection.appId) === installed &&
                    store.resolve(source.id).connection.configVersion === source.configVersion,
                'SESSION_CLOSED',
            );
            signal.throwIfAborted();
        };
        const session = randomUUID();
        const run = async (execute: (id: string) => Promise<unknown>) => {
            const id = randomUUID();
            await check();
            const cancel = () => drivers.cancel(session, id);
            signal.addEventListener('abort', cancel, { once: true });
            try {
                return await execute(id);
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        };
        try {
            await check();
            await drivers.open(installed.root, installed.manifest, config, session, organizationId, user.sqlRead, change);
            const data =
                request.kind === 'change'
                    ? await run(id => drivers.approvedStudioChange(session, id, request.input))
                    : request.kind === 'verify'
                      ? await verifyStudio(request.input, call => run(id => drivers.call(session, id, call)), signal)
                      : await readStudio(request.input, call => run(id => drivers.call(session, id, call)));
            await check();
            return { data };
        } finally {
            await drivers.close(session).catch(() => {});
        }
    }
    return { reset, attach: (id: string) => development.attach(id), readLanceAgent, studioAgent };
}
