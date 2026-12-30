import { DevelopmentServices, type DesktopDevBridge } from '@dory/app-host/dev-services';
import { createDevelopmentStore } from '@dory/app-host/backend';
import { backendInvoker, type serviceProxy } from './backend.js';
import { randomUUID } from 'node:crypto';
import {
    authorizeCall,
    canOpenSessionView,
    commonFeatures,
    connectionCall,
    DRIVER_PROTOCOL_VERSION,
    featureSet,
    grantedDriverFeatures,
    isRemoteConsolePage,
    viewConfig,
    viewStateSchema,
    type AppSession,
    type AppViewConfig,
    type DevEvent,
    type DevLive,
    type DevProject,
    type ExtensionRequest,
    type Manifest,
    type ViewState,
} from '@getdory/app-protocol';
import { checkSize } from '@dory/app-host/runtime/wire';
import { snapshotFeatures, querySnapshotSql, remoteSqlRequest } from '@dory/app-host/runtime';
import { connectDevelopment, type DevelopmentBuild, type DevelopmentChannel } from './development-wire.js';
import type { CollectionBrowser } from './collection-browser.js';
import type { AppResources } from './protocol.js';

export type Grant = { id: string; reader: boolean; config?: AppViewConfig };
type Forward = <T>(request: ExtensionRequest, manifest?: Manifest, grant?: Grant) => Promise<T>;
type Project = {
    info: DevProject;
    build: DevelopmentBuild;
    channel: DevelopmentChannel;
    grant: string;
    epoch: number;
    backendStore: ReturnType<typeof createDevelopmentStore>;
    states: Map<string, ViewState>;
    expires: number;
};
type Page = {
    services: DevelopmentServices;
    project: Project;
    session: AppSession;
    page: string;
    release: () => void;
    running: Map<string, AbortController>;
    backendCalls: Map<string, AbortController>;
    expires: number;
};
const ttl = 30 * 60 * 1000;
function requireAccess(ok: unknown, code = 'FORBIDDEN'): asserts ok {
    if (!ok) throw new Error(code);
}

function liveBinding(manifest: Manifest, input?: DevLive | null) {
    if (!input) return;
    requireAccess(manifest.type === 'connection' && typeof input.connectionId === 'string' && input.connectionId.length && input.connectionId.length <= 256);
    return { connectionId: input.connectionId, config: viewConfig.parse(input.config) };
}

function state(project: Project, key: string, value?: ViewState) {
    if (value !== undefined) {
        requireAccess(project.states.has(key) || project.states.size < 128, 'APP_BUSY');
        project.states.set(key, viewStateSchema.parse(value));
    }
    return project.states.get(key) ?? {};
}

// Development projects never enter the catalog, driver registry or profile store.
// Main owns approval and the transient grant. Only the CLI runs development drivers.
export class DevelopmentHost {
    private readonly projects = new Map<string, Project>();
    private readonly pending = new Set<string>();
    private readonly pages = new Map<string, Page>();
    private owner?: string;
    constructor(
        private readonly resources: Pick<AppResources, 'mountDevelopment'>,
        private readonly emit: (event: DevEvent) => void,
        private readonly browser?: Pick<CollectionBrowser, 'run' | 'revoke'>,
    ) {}

    attach(id: string) {
        if (this.pending.has(id) || this.projects.has(id) || this.projects.size + this.pending.size >= 8) return;
        this.pending.add(id);
        let current: Project | undefined;
        const disconnect = () => {
            this.pending.delete(id);
            if (current && this.projects.get(id) === current) this.stop(id);
        };
        void connectDevelopment(id, {
            build: (build, channel) => {
                const { project, manifest, revision, diagnostics } = build;
                const snapshot = { id, project, manifest, ...diagnostics, contract: build.backend?.contract };
                if (!current) {
                    if (!this.pending.delete(id)) return channel.stop();
                    current = {
                        info: { ...snapshot, status: 'pending', reader: false },
                        channel,
                        build,
                        grant: randomUUID(),
                        epoch: 0,
                        backendStore: createDevelopmentStore(),
                        states: new Map(),
                        expires: Date.now() + 180000,
                    };
                    this.projects.set(id, current);
                    this.emit({ type: 'changed', id });
                    return;
                }
                if (this.projects.get(id) !== current || build.revision <= current.build.revision) return;
                const previous = current.build.diagnostics;
                const changed = project !== current.info.project || previous.manifestDigest !== diagnostics.manifestDigest;
                const reload = previous.contractDigest !== diagnostics.contractDigest || previous.driverDigest !== diagnostics.driverDigest;
                const backendChanged = previous.backendDigest !== diagnostics.backendDigest;
                if (backendChanged) {
                    for (const page of this.pages.values()) if (page.project === current) for (const request of page.backendCalls.values()) request.abort();
                }
                current.build = build;
                if (changed) {
                    this.revoke(current, true);
                    current.info = { ...snapshot, status: 'pending', reader: false };
                    current.expires = Date.now() + 180000;
                } else Object.assign(current.info, snapshot);
                delete current.info.error;
                const backendOnly = backendChanged && previous.frontendDigest === diagnostics.frontendDigest;
                const update = backendOnly ? { type: 'dory:refresh', revision, js: false, css: false } : build.update;
                if (current.info.status !== 'ready') this.emit({ type: 'changed', id });
                else if (!reload && update) this.emit({ type: 'hot', id, update, revision, diagnostics });
                else this.reload(current);
            },
            error: message => {
                if (current && this.projects.get(id) === current) {
                    current.info.error = message;
                    this.emit({ type: 'error', id });
                }
            },
            restart: () => {
                if (current?.info.status === 'ready' && this.projects.get(id) === current) this.reload(current);
            },
            disconnect,
        }).catch(disconnect);
    }

    bind(key: string) {
        if (this.owner && key !== this.owner) this.shutdown();
        this.owner = key;
    }
    private stop(id: string) {
        const project = this.projects.get(id);
        if (!project) return;
        this.projects.delete(id);
        this.revoke(project, true);
        project.channel.stop();
        this.emit({ type: 'stopped', id });
    }
    private close(id: string) {
        const page = this.pages.get(id);
        if (!page) return;
        this.pages.delete(id);
        this.browser?.revoke(id);
        for (const call of page.running.values()) call.abort();
        for (const call of page.backendCalls.values()) call.abort();
        page.release();
    }
    private revoke(project: Project, rotate = false) {
        project.epoch++;
        for (const [id, page] of this.pages) if (project === page.project) this.close(id);
        if (rotate) {
            project.states.clear();
            project.backendStore = createDevelopmentStore();
            project.grant = randomUUID();
        }
    }
    private reload(project: Project) {
        this.revoke(project);
        this.emit({ type: 'reload', id: project.info.id });
    }
    reset() {
        for (const project of this.projects.values()) this.revoke(project);
    }
    shutdown() {
        this.owner = undefined;
        this.pending.clear();
        for (const id of this.projects.keys()) this.stop(id);
    }
    expire() {
        for (const [id, page] of this.pages) if (page.expires <= Date.now()) this.close(id);
        for (const [id, project] of this.projects) if (project.expires <= Date.now()) this.stop(id);
    }

    api(
        forward: Forward,
        check: () => void,
        edit: boolean,
        event?: Electron.IpcMainInvokeEvent,
        sqlRead = false,
        proxy?: ReturnType<typeof serviceProxy>,
        sqlWrite = false,
        owner?: { userId: string; organizationId: string },
    ): Omit<DesktopDevBridge, 'onEvent'> {
        const get = (id: string, status: DevProject['status'] = 'ready') => {
            check();
            const project = this.projects.get(id);
            requireAccess(project?.info.status === status && project.expires > Date.now(), 'SESSION_CLOSED');
            return project;
        };
        const active = (id: string, kind?: Manifest['type']) => {
            const page = this.pages.get(id);
            requireAccess(page && page.expires > Date.now() && get(page.project.info.id) === page.project, 'SESSION_CLOSED');
            requireAccess(!kind || page.session.manifest.type === kind);
            page.expires = Date.now() + ttl;
            return page;
        };
        const driverState = (id: string, view: string, value?: ViewState) => {
            const { project, session } = active(id, 'datasource');
            requireAccess(session.manifest.workspace.views.some(v => v.id === view && canOpenSessionView(v, session)));
            return state(project, 'menu:' + view, value);
        };
        const api: Omit<DesktopDevBridge, 'onEvent'> = {
            // Only AI consent can cross the local runtime boundary during
            // development. KV, configuration and HTTP mocks remain isolated.
            backendManage: async (appId, connectionId, input) => {
                const item = Array.from(this.pages.entries()).find(([, p]) => p.session.manifest.id === appId && p.session.connection.id === connectionId);
                requireAccess(
                    item &&
                        proxy &&
                        input &&
                        typeof input === 'object' &&
                        'action' in input &&
                        typeof input.action === 'string' &&
                        ['ai.status', 'ai.approve', 'ai.revoke'].includes(input.action),
                );
                const page = active(item[0], 'datasource');
                const response = await proxy(page.session.manifest, connectionId, input as { action: string });
                requireAccess(active(item[0]) === page);
                if (input.action === 'ai.revoke') for (const control of page.backendCalls.values()) control.abort();
                return response;
            },
            list: async () => [...this.projects.values()].map(p => p.info),
            approve: async (id, revision, live) => {
                const project = get(id, 'pending');
                requireAccess(project.info.revision === revision, 'CONFLICT');
                requireAccess(!live || edit);
                project.info.live = liveBinding(project.info.manifest, live);
                project.channel.send('accepted');
                project.info.status = 'ready';
                project.expires = Infinity;
                this.emit({ type: 'changed', id });
            },
            configure: async (id, live, reader) => {
                const project = get(id);
                requireAccess(typeof reader === 'boolean');
                requireAccess(!live || edit);
                const binding = liveBinding(project.info.manifest, live);
                this.revoke(project, true);
                project.info.live = binding;
                project.info.reader = reader;
                this.emit({ type: 'reload', id });
            },
            stop: async id => this.stop(id),
            browser: async id => get(id).channel.send('browser'),
            restartDriver: async id => {
                const project = get(id);
                requireAccess(project.info.manifest.type === 'datasource');
                project.channel.send('restartDriver');
            },
            open: async (id, viewId) => {
                const project = get(id);
                const {
                    info: { manifest, reader, live },
                    grant,
                    channel,
                    epoch,
                } = project;
                const view = manifest.workspace.views.find(v => v.id === viewId);
                requireAccess(view);
                let session: AppSession;
                let close: () => void;
                if (manifest.type === 'connection') {
                    const connectionId = live?.connectionId ?? 'sample_' + grant;
                    session = await forward<AppSession>({ action: 'open', connectionId, appId: manifest.id, viewId }, manifest, { id: grant, reader, config: live?.config });
                    close = () => void forward({ action: 'close', sessionId: session.sessionId }).catch(() => {});
                } else {
                    const sessionId = 'dev_' + randomUUID();
                    close = () => void channel.request(sessionId, 'close').catch(() => {});
                    try {
                        const hello = await channel.request(sessionId, 'hello');
                        requireAccess(hello && typeof hello === 'object' && 'protocolVersion' in hello && hello.protocolVersion === DRIVER_PROTOCOL_VERSION, 'DRIVER_INCOMPATIBLE');
                        const { protocolVersion: _, ...features } = hello;
                        const declared = commonFeatures(manifest.driver, featureSet.parse(features));
                        requireAccess(get(id) === project && epoch === project.epoch, 'SESSION_CLOSED');
                        const actual = featureSet.parse(await channel.request(sessionId, 'open'));
                        session = {
                            sessionId,
                            origin: '',
                            manifest,
                            ...snapshotFeatures(grantedDriverFeatures(commonFeatures(declared, actual), sqlRead, sqlWrite)),
                            connection: { id: 'app_' + id, appId: manifest.id, appName: manifest.name, driverId: manifest.driver.id, name: manifest.driver.name, configVersion: 1 },
                        };
                    } catch (error) {
                        close();
                        throw error;
                    }
                }
                try {
                    requireAccess(get(id) === project && epoch === project.epoch, 'SESSION_CLOSED');
                    requireAccess(canOpenSessionView(view, session));
                    const asset = this.resources.mountDevelopment(() => project.build.assets);
                    session.origin = asset.origin;
                    this.pages.set(session.sessionId, {
                        project,
                        session,
                        page: viewId,
                        release: () => {
                            asset.release();
                            close();
                        },
                        running: new Map(),
                        backendCalls: new Map(),
                        services: new DevelopmentServices(manifest),
                        expires: Date.now() + ttl,
                    });
                    return session;
                } catch (error) {
                    close();
                    throw error;
                }
            },
            call: async (sessionId, requestId, input) => {
                const page = active(sessionId, 'datasource');
                const call = authorizeCall(page.session, input, isRemoteConsolePage(page.session, page.page));
                requireAccess(typeof requestId === 'string' && requestId.length <= 128 && !page.running.has(requestId), 'INVALID_REQUEST');
                const controller = new AbortController();
                page.running.set(requestId, controller);
                try {
                    const { manifest, methods, capabilities } = page.session;
                    const channel = page.project.channel;
                    let result: unknown;
                    if (call.method === 'invoke' && call.params.method === 'querySnapshotSql') {
                        result = await querySnapshotSql(
                            page.session,
                            call.params.args,
                            (args, signal) => channel.request(sessionId, 'invoke', { method: 'snapshotSqlPage', args }, signal),
                            controller.signal,
                        );
                    } else if (
                        this.browser &&
                        owner &&
                        manifest.type === 'datasource' &&
                        manifest.driver.browserSites &&
                        call.method === 'invoke' &&
                        (call.params.method === 'collectWithBrowser' || call.params.method === 'browserSession')
                    ) {
                        requireAccess(methods.includes('browserSession') && methods.includes('collectWithBrowser') && capabilities.includes('data.scan'));
                        requireAccess(manifest.workspace.views.some(view => 'path' in view && view.id === page.page));
                        // Keep debug login state in memory and separate from installed connections.
                        const identity = { ...owner, appId: manifest.id, connectionId: page.project.grant, development: true };
                        result = await this.browser.run(identity, sessionId, manifest.driver.browserSites, call.params.method, call.params.args, controller.signal, context => {
                            active(sessionId, 'datasource');
                            return channel.request(sessionId, 'invoke', call.params, controller.signal, context);
                        });
                    } else {
                        result = await channel.request(
                            sessionId,
                            call.method,
                            call.method === 'executeSql'
                                ? remoteSqlRequest(page.session, call.params, false, manifest.type === 'datasource' ? manifest.driver.analyticDialect : undefined)
                                : call.params,
                            controller.signal,
                        );
                    }
                    checkSize(result);
                    active(sessionId);
                    return result;
                } finally {
                    page.running.delete(requestId);
                }
            },
            connectionCall: async (sessionId, requestId, input) => {
                const page = active(sessionId, 'connection');
                const call = connectionCall.parse(input);
                // Ask the runtime to check access to the named view even for storage.
                // Keep the actual value in main so the inspector can clear it atomically.
                const result = await forward({
                    action: 'call',
                    sessionId,
                    requestId,
                    call: call.method === 'saveViewState' ? { method: 'getViewState', params: { viewId: call.params.viewId } } : call,
                });
                active(sessionId);
                if (call.method === 'getViewState' || call.method === 'saveViewState') {
                    const key = call.params.viewId ?? 'menu:' + page.page;
                    if (call.method === 'getViewState') return state(page.project, key);
                    state(page.project, key, call.params.state);
                    return;
                }
                if (call.method === 'removeView') page.project.states.delete(call.params.id);
                return result;
            },
            cancel: async (sessionId, requestId) => {
                const page = active(sessionId);
                page.backendCalls.get(requestId)?.abort();
                if (page.session.manifest.type === 'connection') return forward<void>({ action: 'cancel', sessionId, requestId });
                page.running.get(requestId)?.abort();
            },
            close: async id => this.close(id),
            getState: async (id, view) => driverState(id, view),
            setState: async (id, view, value) => {
                driverState(id, view, value);
            },
            storage: async id => {
                const { project } = active(id);
                return { ...Object.fromEntries(project.states), ...(project.build.backend && !project.info.live ? { backend: project.backendStore.snapshot() } : {}) };
            },
            developmentService: async (id, alias, change) => {
                const page = active(id);
                const checkBinding = () => {
                    requireAccess(page === active(id));
                    if (change) requireAccess(edit && !page.project.info.reader && !!event);
                };
                return page.services.configure(alias, change, checkBinding, () => {
                    for (const controller of page.backendCalls.values()) controller.abort();
                });
            },
            clearStorage: async id => {
                const { project } = active(id);
                project.states.clear();
                project.backendStore = createDevelopmentStore();
            },
        };
        if (event)
            api.backendCall = backendInvoker(event, api, async (id, view, requestId, procedure) => {
                const page = active(id);
                const project = page.project;
                const bundle = project.build.backend;
                requireAccess(bundle && page.page === view);
                return {
                    session: page.session,
                    bundle,
                    scope: project.grant,
                    controllers: page.backendCalls,
                    mock: !page.services.connected,
                    trace: trace => {
                        if (this.pages.get(id) !== page) return;
                        if (page.services.connected || project.info.live || page.session.manifest.type === 'datasource') delete trace.summary;
                        if (trace.summary) trace.summary = trace.summary.replace(/(bearer\s+|password[=:]|token[=:]|api[_-]?key[=:])\S+/gi, '[redacted]');
                        this.emit({ type: 'backend', sessionId: id, id: project.info.id, trace });
                    },
                    check: async () => requireAccess(active(id) === page && project.build.backend?.digest === bundle.digest, 'SESSION_CLOSED'),
                    service: async (method, args, signal) => {
                        if (method.startsWith('ai.')) {
                            requireAccess(proxy && active(id, 'datasource') === page);
                            const { manifest, connection } = page.session;
                            const stamp = await proxy(manifest, connection.id, { action: 'authorize', procedure }, signal);
                            requireAccess(typeof stamp === 'string' && active(id) === page);
                            return proxy(manifest, connection.id, { action: 'operation', requestId, method, args, procedure, stamp }, signal);
                        }
                        if (method.startsWith('http.')) {
                            const fixture = bundle.mocks?.[String(args[0])]?.[String(args[1])];
                            return page.services.request(
                                method,
                                args,
                                signal,
                                async () => requireAccess(active(id) === page && project.build.backend?.digest === bundle.digest, 'SESSION_CLOSED'),
                                () => (method === 'http.stream' ? (fixture?.chunks ?? []) : (fixture?.response ?? null)),
                            );
                        }
                        requireAccess(method !== 'config.set' || (edit && !project.info.reader));
                        return project.backendStore(method, args);
                    },
                };
            });
        return api;
    }
}
