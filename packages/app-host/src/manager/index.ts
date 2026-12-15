import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { appId, version, type AppAction, type AppJob, type Manifest, type InstalledApp, type AppEvent } from '@getdory/app-protocol';
import { extractArchive, verifyManifest } from './archive.js';
import {
    compareVersions,
    compatible,
    decodeCatalog,
    download,
    pickEntries,
    readCatalog,
    readCatalogMedia,
    type CatalogProof,
    type FetchAsset,
    type Trust,
    type Target,
} from './catalog.js';

type Release = { version: string; manifestDigest: string; proof: CatalogProof };
type RecordEntry = { id: string; enabled: boolean; active: Release; previous?: Release };
type RuntimeApp = InstalledApp & { root: string; entry: RecordEntry };
type Task = { controller: AbortController; state?: AppJob };
const installErrors = new Set(['VERIFICATION_FAILED', 'INCOMPATIBLE', 'CATALOG_UNAVAILABLE', 'APP_HEALTH_FAILED']);
type Dependencies = {
    trust: Trust;
    target?: Target;
    fetchAsset: FetchAsset;
    notify: (event: AppEvent) => void;
    health: (root: string, manifest: Manifest) => Promise<void>;
    stop: (id: string) => Promise<void>;
};
function checkIdentity(current: Manifest, next: Manifest) {
    if (
        current.id !== next.id ||
        current.publisher !== next.publisher ||
        current.type !== next.type ||
        (current.type === 'datasource' && next.type === 'datasource' && current.driver.id !== next.driver.id)
    )
        throw new Error('INCOMPATIBLE');
}

export class AppManager {
    private readonly installed = new Map<string, RuntimeApp>();
    private readonly jobs = new Map<string, Task>();
    private readonly switching = new Set<string>();
    private revision = 0;
    private listing?: Awaited<ReturnType<typeof readCatalog>>;
    private readonly registry: string;
    private readonly stage: string;
    constructor(
        private readonly dir: string,
        private readonly deps: Dependencies,
    ) {
        this.registry = path.join(dir, 'registry.json');
        this.stage = path.join(dir, 'staging');
    }
    private root(id: string, v: string) {
        return path.join(this.dir, 'installed', appId.parse(id), version.parse(v));
    }
    private persist() {
        const tmp = this.registry + '.' + randomUUID() + '.tmp';
        writeFileSync(tmp, JSON.stringify({ revision: this.revision, apps: Array.from(this.installed.values(), a => a.entry) }), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, this.registry);
    }
    private async load(entry: RecordEntry): Promise<RuntimeApp> {
        const root = this.root(entry.id, entry.active.version);
        const release = entry.active;
        const rows = decodeCatalog(release.proof, this.deps.trust).apps.filter(item => item.id === entry.id && item.version === release.version);
        const row = pickEntries(rows, this.deps.target).find(item => compatible(item, this.deps.target));
        if (!row) throw new Error('INCOMPATIBLE');
        const { manifest, icon, manifestDigest } = await verifyManifest(root, row);
        if (manifestDigest !== release.manifestDigest) throw new Error('VERIFICATION_FAILED');
        return { root, manifest, icon, entry, enabled: entry.enabled === true };
    }
    async init() {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        await rm(this.stage, { recursive: true, force: true });
        await mkdir(this.stage, { mode: 0o700 });
        if (!existsSync(this.registry)) return;
        const registry = JSON.parse(readFileSync(this.registry, 'utf8')) as { revision: number; apps: RecordEntry[] };
        this.revision = registry.revision;
        for (const entry of registry.apps) {
            try {
                this.installed.set(entry.id, await this.load(entry));
            } catch {
                if (entry.previous) {
                    try {
                        this.installed.set(entry.id, await this.load({ ...entry, active: entry.previous, previous: undefined }));
                    } catch {
                        /* Existing connections offer reinstallation. */
                    }
                }
            }
        }
    }
    list(): InstalledApp[] {
        return Array.from(this.installed.values(), a => ({ manifest: a.manifest, icon: a.icon, enabled: a.enabled, lastGoodVersion: a.entry.previous?.version }));
    }
    activeJobs(): AppJob[] {
        return Array.from(this.jobs.values()).flatMap(task => (task.state ? [task.state] : []));
    }
    get(id: string) {
        if (this.switching.has(id)) throw new Error('APP_BUSY');
        const app = this.installed.get(id);
        if (!app) throw new Error('APP_MISSING');
        if (!app.enabled) throw new Error('APP_DISABLED');
        return app;
    }
    async catalog(signal?: AbortSignal) {
        const listing = await readCatalog(this.deps.fetchAsset, this.deps.trust, signal);
        if (listing.catalog.revision < this.revision) throw new Error('VERIFICATION_FAILED');
        this.revision = listing.catalog.revision;
        this.listing = listing;
        this.persist();
        return pickEntries(listing.catalog.apps, this.deps.target);
    }
    async catalogMedia() {
        const listing = this.listing;
        if (!listing) return [];
        // Missing, stale or corrupt media is equivalent to a legacy single-image catalog.
        const media = await readCatalogMedia(this.deps.fetchAsset, this.deps.trust, listing.catalog, this.deps.target).catch(() => []);
        return this.listing === listing ? media : [];
    }
    private async activate(id: string, next: RuntimeApp | undefined) {
        const old = this.installed.get(id);
        this.switching.add(id);
        try {
            if (old) await this.deps.stop(id);
            if (next) this.installed.set(id, next);
            else this.installed.delete(id);
            try {
                this.persist();
            } catch (error) {
                if (old) this.installed.set(id, old);
                else this.installed.delete(id);
                throw error;
            }
            this.deps.notify({ type: 'changed' });
        } finally {
            this.switching.delete(id);
        }
    }
    async manage(action: AppAction, id: string) {
        appId.parse(id);
        if (action === 'cancel') {
            const task = this.jobs.get(id);
            if (task?.state?.phase === 'preparing' || task?.state?.phase === 'downloading') task.controller.abort();
            return;
        }
        if (this.jobs.has(id)) throw new Error('APP_BUSY');
        const task: Task = { controller: new AbortController() };
        this.jobs.set(id, task);
        let failure: string | undefined;
        let signal: AbortSignal | undefined;
        const old = this.installed.get(id);
        try {
            if (action === 'uninstall') {
                if (old) await this.activate(id, undefined);
                await rm(path.dirname(this.root(id, '0.0.0')), { recursive: true, force: true });
                return;
            }
            if (action === 'disable' || action === 'enable') {
                if (!old) throw new Error('APP_MISSING');
                const enabled = action === 'enable';
                if (old.enabled !== enabled) await this.activate(id, await this.load({ ...old.entry, enabled }));
                return;
            }
            if (action !== 'install' && action !== 'update' && action !== 'rollback') throw new Error('INVALID_REQUEST');
            const progress = (phase: AppJob['phase'], received = 0, total = 0) => {
                task.state = { appId: id, action, phase, received, total };
                this.deps.notify({ type: 'job', job: task.state });
            };
            if (action === 'rollback') {
                if (!old?.entry.previous) throw new Error('INVALID_REQUEST');
                progress('installing');
                const next = await this.load({ ...old.entry, active: old.entry.previous, previous: old.entry.active });
                checkIdentity(old.manifest, next.manifest);
                await this.deps.health(next.root, next.manifest);
                progress('finishing');
                await this.activate(id, next);
                return;
            }
            signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(300000)]);
            progress('preparing');
            if (!this.listing) await this.catalog(signal);
            signal.throwIfAborted();
            const listing = this.listing;
            const row = listing && pickEntries(listing.catalog.apps, this.deps.target).find(item => item.id === id && compatible(item, this.deps.target));
            if (!listing || !row) throw new Error('INCOMPATIBLE');
            if (old?.manifest.version === row.version) return;
            if (old && (old.manifest.publisher !== row.publisher || compareVersions(row.version, old.manifest.version) < 0)) throw new Error('VERIFICATION_FAILED');
            const root = this.root(id, row.version);
            const tmp = await mkdtemp(path.join(this.stage, 'install-'));
            const incoming = path.join(tmp, 'app');
            const file = path.join(tmp, 'package.doryapp');
            try {
                await mkdir(incoming, { mode: 0o700 });
                signal.throwIfAborted();
                progress('downloading', 0, row.size);
                await download(this.deps.fetchAsset, row, file, signal, received => {
                    progress(received === row.size ? 'verifying' : 'downloading', received, row.size);
                });
                signal.throwIfAborted();
                progress('installing', row.size, row.size);
                const verified = await (async () => {
                    try {
                        await extractArchive(file, incoming, signal);
                        return await verifyManifest(incoming, row);
                    } catch {
                        throw new Error('VERIFICATION_FAILED');
                    }
                })();
                if (old) checkIdentity(old.manifest, verified.manifest);
                signal.throwIfAborted();
                await this.deps.health(incoming, verified.manifest).catch(() => {
                    throw new Error('APP_HEALTH_FAILED');
                });
                signal.throwIfAborted();
                progress('finishing', row.size, row.size);
                await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
                // A pending installation may have been interrupted after the directory rename.
                if (existsSync(root)) await rm(root, { recursive: true, force: true });
                await rename(incoming, root);
                const entry: RecordEntry = {
                    id,
                    enabled: old?.enabled ?? true,
                    active: { version: row.version, manifestDigest: verified.manifestDigest, proof: listing.proof },
                    previous: old?.entry.active,
                };
                await this.activate(id, { root, manifest: verified.manifest, icon: verified.icon, enabled: entry.enabled, entry });
                const keep = [row.version, entry.previous?.version];
                // Activation is committed. Cleanup failures must not turn it into a failed installation.
                for (const child of await readdir(path.dirname(root)).catch(() => [])) {
                    if (!keep.includes(child) && version.safeParse(child).success) await rm(this.root(id, child), { recursive: true, force: true }).catch(() => {});
                }
            } finally {
                await rm(tmp, { recursive: true, force: true }).catch(() => {});
            }
        } catch (error) {
            if (!task.state) throw error;
            // Never forward native filesystem or fetch error messages to the renderer.
            if (task.controller.signal.aborted) failure = 'CANCELLED';
            else if (signal?.aborted && task.state.phase !== 'finishing') failure = 'APP_INSTALL_TIMEOUT';
            else failure = error instanceof Error && installErrors.has(error.message) ? error.message : 'APP_INSTALL_FAILED';
            throw new Error(failure);
        } finally {
            this.jobs.delete(id);
            if (task.state) this.deps.notify({ type: 'settled', appId: id, error: failure });
        }
    }
}
