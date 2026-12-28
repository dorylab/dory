import type { BackendTunnel } from '../backend-wire.js';
import { loadBundle, runBackend, backendHealth } from '../backend.js';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { appId, grantedDriverFeatures, hasNativeExplorerEntry, isRemoteConsolePage, type AppProbe, type AppSession, type Manifest } from '@getdory/app-protocol';
import { resolveAsset } from '../assets.js';
import type { AppHost, Scope } from '../client.js';
import { AppManager } from '../manager/index.js';
import type { FetchAsset, Target, Trust } from '../manager/catalog.js';
import { DriverRuntime } from '../runtime/index.js';
import type { LaunchDriver } from '../runtime/host.js';

const launch =
    (bootstrap: string): LaunchDriver =>
    (root, entry) => {
        const child = fork(bootstrap, [entry], {
            cwd: root,
            env: { LANG: 'en_US.UTF-8' },
            execArgv: [],
            serialization: 'advanced',
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        return {
            get pid() {
                return child.pid;
            },
            once: (event, handler) => child.once(event === 'exit' ? 'close' : event, handler),
            on: (event, handler) => child.on(event, handler),
            postMessage: request => child.send(request),
            kill: () => child.kill('SIGKILL'),
        };
    };

type Binding = Scope & { connectionId: string; appId: string; fingerprint: string; expires: number; page?: string; session?: AppSession };
type Candidate = { actorId: string; probe: AppProbe; root: string; finish: (success: boolean) => void };
const lifetime = 30 * 60 * 1000;
const pages = (manifest: Manifest) => [...new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))])];

export async function createAppService(storage: string, trust: Trust, driverBootstrap: string, fetchAsset: FetchAsset, target: Target = 'server') {
    const activations = new Map<string, string>();
    const sessions = new Map<string, Binding>();
    const calls = new Map<AbortController, { app: string; sid: string }>();
    function invalidate(sid: string) {
        sessions.delete(sid);
        for (const [controller, call] of calls) if (call.sid === sid) controller.abort();
    }
    const drivers = new DriverRuntime(invalidate, launch(driverBootstrap));
    const actors = new Map<string, string>();
    const failures = new Map<string, string>();
    const candidates = new Map<string, Candidate>();
    const manager = new AppManager(storage, {
        trust,
        target,
        fetchAsset,
        notify: event => {
            if (event.type === 'settled' && event.error && event.error !== 'CANCELLED') failures.set(event.appId, event.error);
        },
        stop: id => {
            if (id) candidates.get(id)?.finish(false);
            for (const [sid, binding] of sessions) if (!id || binding.appId === id) invalidate(sid);
            for (const [controller, call] of calls) if (!id || call.app === id) controller.abort();
            if (id) activations.delete(id);
            else activations.clear();
            return drivers.stop(id);
        },
        async health(root, manifest, check) {
            const actorId = actors.get(manifest.id);
            if (!actorId) throw new Error('APP_HEALTH_FAILED');
            await backendHealth(root, manifest);
            check();
            await drivers.health(root, manifest);
            check();
            if (hasNativeExplorerEntry(manifest)) return;
            // Only the initiating user may acknowledge this one-time probe.
            // Never make the candidate available through manager.get before success.
            const probe: AppProbe = { token: randomUUID(), appId: manifest.id, version: manifest.version, paths: pages(manifest), apiVersion: manifest.apiVersion };
            await new Promise<void>((resolve, reject) => {
                const finish = (success: boolean) => {
                    clearTimeout(timer);
                    candidates.delete(manifest.id);
                    if (success) resolve();
                    else reject(new Error('APP_HEALTH_FAILED'));
                };
                const timer = setTimeout(() => finish(false), 60000);
                candidates.set(manifest.id, { probe, root: join(root, manifest.ui.root), actorId, finish });
            });
        },
    });
    await manager.init();

    function active(scope: Scope, id: string) {
        const binding = sessions.get(id);
        if (!binding?.session || binding.expires <= Date.now() || binding.userId !== scope.userId || binding.organizationId !== scope.organizationId) {
            throw new Error('SESSION_CLOSED');
        }
        if (manager.get(binding.appId).manifest.version !== binding.session.manifest.version) throw new Error('SESSION_CLOSED');
        binding.expires = Date.now() + lifetime;
        return binding.session;
    }
    async function close(id: string) {
        invalidate(id);
        await drivers.close(id).catch(() => {});
    }
    const expiry = setInterval(() => {
        for (const [id, binding] of sessions) if (binding.expires <= Date.now()) void close(id);
    }, 60000);
    expiry.unref();

    const api: AppHost = {
        async list(actorId) {
            const candidate = actorId ? [...candidates.values()].find(c => c.actorId === actorId) : undefined;
            return {
                platform: process.platform,
                arch: process.arch,
                nativeTrust: manager.nativeTrust,
                installed: manager.list().map(app => {
                    if (!app.enabled) return app;
                    const id = app.manifest.id;
                    if (!activations.has(id)) activations.set(id, randomUUID());
                    return { ...app, activationId: activations.get(id) };
                }),
                jobs: manager.activeJobs(),
                failures: Object.fromEntries(failures),
                probe: candidate?.probe,
            };
        },
        catalog: () => manager.catalog(),
        catalogSnapshot: mode => manager.catalogSnapshot(mode),
        catalogScreenshot: input => manager.catalogScreenshot(input),
        catalogMedia: (revision, force) => manager.catalogMedia(revision, force),
        startImport: (kind, actor) => manager.imports.start(kind, actor),
        importChunk: (token, name, offset, bytes, actor) => manager.imports.chunk(token, name, offset, bytes, actor),
        prepareImport: (token, actor) => manager.review(manager.imports.prepare(token, actor), actor),
        cancelImport: (token, actor) => manager.imports.cancel(token, actor),
        setNativeTrust: enabled => manager.setNativeTrust(enabled),
        async approveImport(token, nativeApproved, actor) {
            const { id } = manager.imports.candidate(token, actor).manifest;
            if (actors.has(id)) throw new Error('APP_BUSY');
            // Approval checks are synchronous. Health checks run as a job so
            // the initiating browser can inspect the pending app in a sandbox.
            const work = manager.approveImport(token, nativeApproved, actor);
            actors.set(id, actor.userId);
            failures.delete(id);
            void work
                .catch(() => {
                    if (!failures.has(id)) failures.set(id, 'APP_INSTALL_FAILED');
                })
                .finally(() => actors.delete(id));
        },
        async manage(action, id, actorId, nativeApproved) {
            if (!actorId || !appId.safeParse(id).success) throw new Error('INVALID_REQUEST');
            if (action === 'cancel') return manager.manage(action, id);
            if (actors.has(id)) throw new Error('APP_BUSY');
            if (
                action === 'rollback' &&
                manager.list().some(app => app.manifest.id === id && app.source === 'local' && app.manifest.type === 'datasource') &&
                (!manager.nativeTrust || nativeApproved !== true)
            )
                throw new Error('NATIVE_TRUST_REQUIRED');
            if ((action === 'install' || action === 'update') && id.startsWith('local.')) throw new Error('INVALID_REQUEST');
            // Installing an existing app must never implicitly authorize an update.
            if (action === 'install' && manager.list().some(app => app.manifest.id === id)) return;
            actors.set(id, actorId);
            failures.delete(id);
            const work = manager.manage(action, id, nativeApproved).finally(() => actors.delete(id));
            if (action === 'install' || action === 'update' || action === 'rollback') {
                // The initiating browser must be free to poll jobs and run the SDK probe.
                void work.catch(() => {
                    if (!failures.has(id)) failures.set(id, 'APP_INSTALL_FAILED');
                });
                return;
            }
            await work;
        },
        async probe(actorId, token, success) {
            const candidate = [...candidates.values()].find(c => c.probe.token === token && c.actorId === actorId);
            if (!candidate || typeof success !== 'boolean') throw new Error('FORBIDDEN');
            candidate.finish(success);
        },
        async asset(id, version, path, actorId) {
            // Opaque sandbox frames load static scripts without user credentials.
            // HTML documents always require the corresponding web authorization.
            const candidate = candidates.get(id);
            const route = path.endsWith('/') ? path : path + '/';
            if (candidate?.probe.version === version) {
                const asset = await resolveAsset(candidate.root, path);
                if (!asset || (asset.type === 'text/html' && (candidate.actorId !== actorId || !candidate.probe.paths.includes(route)))) return null;
                return { ...asset, staged: true };
            }
            try {
                const { root, manifest } = manager.get(id);
                if (manifest.version !== version || hasNativeExplorerEntry(manifest)) return null;
                const asset = await resolveAsset(join(root, manifest.ui.root), path);
                if (!asset || (asset.type === 'text/html' && !pages(manifest).includes(route))) return null;
                return { ...asset, staged: false };
            } catch {
                return null;
            }
        },
        async test({ organizationId, appId, directory, remote, network }) {
            const target = manager.get(appId);
            await drivers.test(target.root, target.manifest, directory ?? { remote, network }, organizationId);
            if (manager.get(appId) !== target) throw new Error('SESSION_CLOSED');
        },
        async open({ userId, organizationId, connection, directory, remote, network, fingerprint, sqlRead, sqlWrite, page }) {
            const target = manager.get(connection.appId);
            const { root, manifest, icon } = target;
            if (manifest.type !== 'datasource' || manifest.driver.id !== connection.driverId) throw new Error('DRIVER_INCOMPATIBLE');
            const sessionId = randomUUID();
            const binding: Binding = {
                userId,
                organizationId,
                connectionId: connection.id,
                appId: connection.appId,
                fingerprint,
                page,
                expires: Date.now() + lifetime,
            };
            sessions.set(sessionId, binding);
            try {
                const features = await drivers.open(root, manifest, directory ?? { remote, network }, sessionId, organizationId, sqlRead, sqlWrite);
                if (sessions.get(sessionId) !== binding || manager.get(connection.appId) !== target) throw new Error('SESSION_CLOSED');
                binding.session = {
                    sessionId,
                    connection,
                    manifest,
                    icon,
                    origin: '/dory-app/' + manifest.id + '/' + manifest.version,
                    ...grantedDriverFeatures(features, sqlRead, sqlWrite),
                };
                return binding.session;
            } catch (error) {
                await close(sessionId);
                throw error;
            }
        },
        async session(scope, id) {
            return { ...active(scope, id), page: sessions.get(id)!.page, fingerprint: sessions.get(id)!.fingerprint };
        },
        async call(scope, id, requestId, call) {
            const session = active(scope, id);
            const result = await drivers.call(id, requestId, call, isRemoteConsolePage(session, sessions.get(id)?.page));
            active(scope, id);
            return result;
        },
        async approvedStudioChange(scope, id, requestId, input) {
            const session = active(scope, id);
            if (session.connection.id !== input.connectionId || session.connection.driverId !== input.driver) throw Error('FORBIDDEN');
            return drivers.approvedStudioChange(id, requestId, input);
        },
        async cancel(scope, id, requestId) {
            active(scope, id);
            drivers.cancel(id, requestId);
        },
        async close(scope, id) {
            if (!sessions.has(id)) return;
            active(scope, id);
            await close(id);
        },
        async revoke(filter) {
            const matches = [...sessions].filter(
                ([, b]) =>
                    (filter.userId === undefined || filter.userId === b.userId) &&
                    (filter.organizationId === undefined || filter.organizationId === b.organizationId) &&
                    (filter.appId === undefined || filter.appId === b.appId) &&
                    (filter.connectionId === undefined || filter.connectionId === b.connectionId),
            );
            await Promise.all(matches.map(([id]) => close(id)));
        },
    };

    async function stop() {
        clearInterval(expiry);
        for (const controller of calls.keys()) controller.abort();
        for (const candidate of candidates.values()) candidate.finish(false);
        await drivers.stop();
    }
    const backend: BackendTunnel = async ({ session, userId, organizationId, activation, call }, callbacks) => {
        const id = session.manifest.id;
        const current = manager.get(id);
        const sid = session.sessionId;
        // The private gateway authenticates extensions. For native connections
        // the host also owns the authoritative driver session and page grant.
        const resolve = () => {
            if (current.manifest.type === 'connection') return session;
            const value = active({ userId, organizationId }, sid);
            if (value.manifest.id !== id || value.connection.id !== session.connection.id || !call.viewId || sessions.get(sid)?.page !== call.viewId) throw Error('FORBIDDEN');
            return value;
        };
        const binding = resolve();
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, callbacks.signal]);
        const check = async () => {
            await callbacks.check();
            if (
                signal.aborted ||
                current !== manager.get(id) ||
                activations.get(id) !== activation ||
                !activation ||
                session.manifest.version !== current.manifest.version ||
                binding !== resolve()
            )
                throw Error('SESSION_CLOSED');
        };
        calls.set(controller, { app: id, sid });
        try {
            await check();
            const bundle = await loadBundle(current.root, current.manifest);
            return await runBackend({
                manifest: current.manifest,
                features: binding,
                connection: binding.connection,
                scope: JSON.stringify([userId, id]),
                bundle,
                call,
                check,
                operation: callbacks.operation,
                signal,
                onEvent: callbacks.event,
            });
        } finally {
            calls.delete(controller);
        }
    };
    return { api, stop, backend };
}
