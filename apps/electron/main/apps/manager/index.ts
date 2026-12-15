import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { appId, version, type AppAction, type Manifest, type InstalledApp, type AppEvent } from '@dory/app-protocol';
import { extractArchive, verifyManifest } from './archive.js';
import { compatible, decodeCatalog, download, pickEntries, readCatalog, type CatalogProof, type FetchAsset, type Trust } from './catalog.js';

type Release = { version: string; manifestDigest: string; proof: CatalogProof };
type RecordEntry = { id: string; enabled: boolean; active: Release; previous?: Release };
type RuntimeApp = InstalledApp & { root: string; entry: RecordEntry };
type Dependencies = {
    trust: Trust;
    fetchAsset: FetchAsset;
    notify: (event: AppEvent) => void;
    health: (root: string, manifest: Manifest) => Promise<void>;
    stop: (id: string) => Promise<void>;
};
export class AppManager {
    private readonly installed = new Map<string, RuntimeApp>();
    private readonly jobs = new Map<string, AbortController>();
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
        const row = decodeCatalog(release.proof, this.deps.trust).apps.find(item => item.id === entry.id && item.version === release.version && compatible(item));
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
    get(id: string) {
        if (this.switching.has(id)) throw new Error('APP_BUSY');
        const app = this.installed.get(id);
        if (!app) throw new Error('APP_MISSING');
        if (!app.enabled) throw new Error('APP_DISABLED');
        return app;
    }
    async catalog() {
        const listing = await readCatalog(this.deps.fetchAsset, this.deps.trust);
        if (listing.catalog.revision < this.revision) throw new Error('VERIFICATION_FAILED');
        this.revision = listing.catalog.revision;
        this.listing = listing;
        this.persist();
        return pickEntries(listing.catalog.apps);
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
            this.jobs.get(id)?.abort();
            return;
        }
        if (this.jobs.has(id)) throw new Error('APP_BUSY');
        const job = new AbortController();
        this.jobs.set(id, job);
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
            if (action === 'rollback' && old?.entry.previous) {
                const next = await this.load({ ...old.entry, active: old.entry.previous, previous: old.entry.active });
                await this.deps.health(next.root, next.manifest);
                await this.activate(id, next);
                return;
            }
            if (action !== 'install' && action !== 'update') throw new Error('INVALID_REQUEST');
            if (!this.listing) await this.catalog();
            const listing = this.listing;
            const row = listing?.catalog.apps.find(item => item.id === id && compatible(item));
            if (!listing || !row) throw new Error('INCOMPATIBLE');
            if (old?.manifest.version === row.version) return;
            if (old && (old.manifest.publisher !== row.publisher || compareVersions(row.version, old.manifest.version) < 0)) throw new Error('VERIFICATION_FAILED');
            const root = this.root(id, row.version);
            const tmp = await mkdtemp(path.join(this.stage, 'install-'));
            const incoming = path.join(tmp, 'app');
            const file = path.join(tmp, 'package.doryapp');
            const signal = AbortSignal.any([job.signal, AbortSignal.timeout(300000)]);
            try {
                await mkdir(incoming, { mode: 0o700 });
                await download(this.deps.fetchAsset, row, file, signal, received => this.deps.notify({ type: 'progress', appId: id, received, total: row.size }));
                const verified = await (async () => {
                    try {
                        await extractArchive(file, incoming, signal);
                        return await verifyManifest(incoming, row);
                    } catch {
                        throw new Error('VERIFICATION_FAILED');
                    }
                })();
                if (old && old.manifest.driver?.id !== verified.manifest.driver?.id) throw new Error('INCOMPATIBLE');
                signal.throwIfAborted();
                await this.deps.health(incoming, verified.manifest).catch(() => {
                    throw new Error('APP_HEALTH_FAILED');
                });
                signal.throwIfAborted();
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
                for (const child of await readdir(path.dirname(root))) {
                    if (!keep.includes(child) && version.safeParse(child).success) await rm(this.root(id, child), { recursive: true, force: true }).catch(() => {});
                }
            } finally {
                await rm(tmp, { recursive: true, force: true });
            }
        } catch (error) {
            if (job.signal.aborted) throw new Error('CANCELLED');
            throw error;
        } finally {
            this.jobs.delete(id);
        }
    }
}
function compareVersions(a: string, b: string) {
    const aa = a.split('.').map(Number),
        bb = b.split('.').map(Number);
    return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
}
