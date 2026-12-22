import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import {
    CATALOG_TTL,
    screenshotRequest,
    type CatalogMode,
    type CatalogMedia,
    type ScreenshotRequest,
    appId,
    version,
    type AppAction,
    type AppJob,
    type Manifest,
    type InstalledApp,
    type AppEvent,
    type LocalCandidate,
} from '@getdory/app-protocol';
import type { ImportActor } from '../client.js';
import { extractArchive, verifyManifest, verifyLocal } from './archive.js';
import { CatalogCache } from './catalog-cache.js';
import { LocalImports } from './imports.js';
import {
    compareVersions,
    compatible,
    decodeCatalog,
    decodeInstalledCatalog,
    download,
    pickEntries,
    readCatalog,
    readMediaProof,
    decodeMedia,
    type CatalogProof,
    type FetchAsset,
    type Trust,
    type Target,
} from './catalog.js';

type Release = { version: string; manifestDigest: string } & (
    | { source?: 'catalog'; proof: CatalogProof }
    | { source: 'local'; contentSha256: string; approvedAt: string; nativeApproved: boolean }
);
type RecordEntry = { id: string; enabled: boolean; active: Release; previous?: Release };
type RuntimeApp = InstalledApp & { root: string; entry: RecordEntry };
type Task = { controller: AbortController; state?: AppJob; native?: boolean };
const installErrors = new Set(['VERIFICATION_FAILED', 'INCOMPATIBLE', 'CATALOG_UNAVAILABLE', 'APP_HEALTH_FAILED', 'NATIVE_TRUST_REQUIRED', 'SESSION_CLOSED']);
type Dependencies = {
    trust: Trust;
    bundledCatalog?: () => Promise<{ url: string; proof: CatalogProof; media?: CatalogProof }>;
    target?: Target;
    fetchAsset: FetchAsset;
    fetchScreenshot?: (url: string, limit: number) => Promise<Buffer>;
    notify: (event: AppEvent) => void;
    health: (root: string, manifest: Manifest, check: () => void) => Promise<void>;
    stop: (id: string) => Promise<void>;
};
function checkIdentity(current: Manifest, next: Manifest) {
    if (
        current.id !== next.id ||
        current.publisher !== next.publisher ||
        current.type !== next.type ||
        current.apiVersion !== next.apiVersion ||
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
    private readonly cache: CatalogCache;
    private savedAt = 0;
    private restoration?: Promise<void>;
    private refreshing?: Promise<void>;
    private media?: CatalogMedia[];
    private loadingMedia?: Promise<CatalogMedia[]>;
    private readonly registry: string;
    private readonly stage: string;
    readonly imports: LocalImports;
    private trusted = false;
    private trustRevision = 0;
    get nativeTrust() {
        return this.trusted;
    }
    constructor(
        private readonly dir: string,
        private readonly deps: Dependencies,
    ) {
        this.cache = new CatalogCache(dir, deps.trust, deps.fetchScreenshot);
        this.registry = path.join(dir, 'registry.json');
        this.stage = path.join(dir, 'staging');
        this.imports = new LocalImports(this.stage, deps.target);
    }
    private root(id: string, v: string) {
        return path.join(this.dir, 'installed', appId.parse(id), version.parse(v));
    }
    private persist() {
        const tmp = this.registry + '.' + randomUUID() + '.tmp';
        writeFileSync(tmp, JSON.stringify({ revision: this.revision, nativeTrust: this.trusted, apps: Array.from(this.installed.values(), a => a.entry) }), {
            mode: 0o600,
            flag: 'wx',
        });
        renameSync(tmp, this.registry);
    }
    async setNativeTrust(enabled: boolean) {
        if (typeof enabled !== 'boolean') throw new Error('INVALID_REQUEST');
        if (enabled) {
            this.trusted = true;
            try {
                this.persist();
            } catch {
                this.trusted = false;
                throw new Error('APP_INSTALL_FAILED');
            }
        } else {
            this.trusted = false;
            this.trustRevision++;
            const stop = new Set<string>();
            for (const [id, app] of this.installed) {
                if (app.source !== 'local' || app.manifest.type !== 'datasource') continue;
                app.enabled = app.entry.enabled = false;
                stop.add(id);
            }
            for (const [id, task] of this.jobs) if (task.native) stop.add(id);
            // Revoke live sessions even when the registry cannot be written.
            try {
                this.persist();
            } finally {
                await Promise.all([...stop].map(id => this.deps.stop(id)));
            }
        }
        this.deps.notify({ type: 'changed' });
    }
    private checkDriver(manifest: Manifest) {
        if (manifest.type !== 'datasource') return;
        for (const { manifest: other } of this.installed.values()) {
            if (other.id !== manifest.id && other.type === 'datasource' && other.driver.id.toLowerCase() === manifest.driver.id.toLowerCase()) throw new Error('INCOMPATIBLE');
        }
    }
    private checkImport({ manifest }: LocalCandidate) {
        this.checkDriver(manifest);
        const old = this.installed.get(manifest.id);
        if (!old) return;
        if (old.source !== 'local') throw new Error('INCOMPATIBLE');
        checkIdentity(old.manifest, manifest);
        // Also protect the cached version after a rollback.
        if ([old.entry.active, old.entry.previous].some(release => release && compareVersions(manifest.version, release.version) <= 0)) throw new Error('NEWER_VERSION_REQUIRED');
    }
    async review(preparation: Promise<LocalCandidate>, actor: ImportActor) {
        const candidate = await preparation;
        try {
            this.checkImport(candidate);
            return candidate;
        } catch (error) {
            await this.imports.cancel(candidate.token, actor);
            throw error;
        }
    }
    approveImport(token: string, nativeApproved: boolean, actor: ImportActor, check?: () => void) {
        const candidate = this.imports.candidate(token, actor);
        const { id, type } = candidate.manifest;
        if (this.jobs.has(id)) throw new Error('APP_BUSY');
        this.checkImport(candidate);
        if (type === 'datasource' && (!this.trusted || nativeApproved !== true)) throw new Error('NATIVE_TRUST_REQUIRED');
        const stage = this.imports.claim(token, actor);
        return this.run(this.installed.has(id) ? 'update' : 'install', id, nativeApproved, check, stage);
    }
    private async load(entry: RecordEntry): Promise<RuntimeApp> {
        const root = this.root(entry.id, entry.active.version);
        const release = entry.active;
        if (entry.id.startsWith('local.') !== (release.source === 'local')) throw new Error('VERIFICATION_FAILED');
        if (release.source === 'local') {
            const { manifest, icon, contentSha256, manifestDigest } = await verifyLocal(root, this.deps.target);
            if (manifest.id !== entry.id || manifest.version !== release.version || manifestDigest !== release.manifestDigest || contentSha256 !== release.contentSha256)
                throw new Error('VERIFICATION_FAILED');
            if (manifest.type === 'datasource') {
                if (release.nativeApproved !== true) throw new Error('VERIFICATION_FAILED');
                if (!this.trusted) entry.enabled = false;
            }
            this.checkDriver(manifest);
            return { root, manifest, icon, entry, source: 'local', enabled: entry.enabled === true };
        }
        const rows = decodeInstalledCatalog(release.proof, this.deps.trust).apps.filter(item => item.id === entry.id && item.version === release.version);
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
        const registry = JSON.parse(readFileSync(this.registry, 'utf8')) as { revision: number; apps: RecordEntry[]; nativeTrust?: boolean };
        this.trusted = registry.nativeTrust === true;
        this.revision = registry.revision;
        for (const entry of registry.apps) {
            try {
                this.installed.set(entry.id, await this.load(entry));
            } catch {
                if (entry.previous) {
                    try {
                        const restored = await this.load({ ...entry, active: entry.previous, previous: undefined });
                        // A damaged install must not silently switch native code to another version.
                        if (restored.source === 'local' && restored.manifest.type === 'datasource') restored.enabled = restored.entry.enabled = false;
                        this.installed.set(entry.id, restored);
                    } catch {
                        /* Existing connections offer reinstallation. */
                    }
                }
            }
        }
    }
    list(): InstalledApp[] {
        return Array.from(this.installed.values(), a => ({
            manifest: a.manifest,
            icon: a.icon,
            enabled: a.enabled,
            lastGoodVersion: a.entry.previous?.version,
            source: a.source ?? 'catalog',
        }));
    }
    activeJobs(): AppJob[] {
        return Array.from(this.jobs.values()).flatMap(task => (task.state ? [task.state] : []));
    }
    get(id: string) {
        if (this.switching.has(id)) throw new Error('APP_BUSY');
        const app = this.installed.get(id);
        if (!app) throw new Error('APP_MISSING');
        if (!app.enabled || (app.source === 'local' && app.manifest.type === 'datasource' && !this.trusted)) throw new Error('APP_DISABLED');
        return app;
    }
    private ensureRestored() {
        return (this.restoration ??= this.restoreCatalog());
    }
    private async restoreCatalog() {
        const { trust, target } = this.deps;
        const decode = (proof: CatalogProof, url: string) => {
            const fallback = trust.url === 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json' && url === new URL('catalog-v2.json', trust.url).href;
            if (url !== trust.url && !fallback) throw new Error('VERIFICATION_FAILED');
            return decodeCatalog(proof, trust);
        };
        const listing = await this.cache.read('catalog', ({ proof, url, savedAt }) => {
            const catalog = decode(proof, url);
            if (catalog.revision !== this.revision) throw new Error('VERIFICATION_FAILED');
            return { proof, url, catalog, savedAt };
        });
        const bundled = await this.deps
            .bundledCatalog?.()
            .then(({ proof, url, media }) => ({ proof, url, media, catalog: decode(proof, url) }))
            .catch(() => undefined);
        // Never roll back a revision seen on this profile, even if its disk cache was lost.
        if (bundled && bundled.catalog.revision >= this.revision && (!listing || bundled.catalog.revision > this.revision)) {
            this.listing = { proof: bundled.proof, url: bundled.url, catalog: bundled.catalog };
            this.revision = bundled.catalog.revision;
            // Leave savedAt at zero so the first online session revalidates the packaged copy.
        } else if (listing) {
            this.listing = listing;
            this.savedAt = listing.savedAt;
        }
        if (!this.listing) return;
        const current = this.listing;
        const icons = (proof: CatalogProof) => decodeMedia(proof, trust, current.catalog, target).filter(row => !row.id.startsWith('local.'));
        if (current === listing) {
            this.media = await this.cache.read('media', ({ proof, url }) => {
                if (url !== current.url) throw new Error('VERIFICATION_FAILED');
                return icons(proof);
            });
        }
        if (!this.media && bundled?.media && bundled.url === current.url && bundled.catalog.revision === this.revision) {
            try {
                this.media = icons(bundled.media);
            } catch {
                // Media is optional and can be fetched separately from the signed catalog.
            }
        }
    }
    private async refreshCatalog() {
        const listing = await readCatalog(this.deps.fetchAsset, this.deps.trust);
        if (listing.catalog.revision < this.revision) throw new Error('VERIFICATION_FAILED');
        if (listing.catalog.revision !== this.revision || listing.url !== this.listing?.url) {
            this.media = undefined;
            this.loadingMedia = undefined;
        }
        this.revision = listing.catalog.revision;
        this.listing = listing;
        this.savedAt = Date.now();
        this.persist();
        await this.cache.write('catalog', { proof: listing.proof, url: listing.url, savedAt: this.savedAt });
    }
    async catalogSnapshot(mode: CatalogMode) {
        if (!['cached', 'auto', 'refresh'].includes(mode)) throw new Error('INVALID_REQUEST');
        await this.ensureRestored();
        const age = () => (Date.now() < this.savedAt ? CATALOG_TTL : Date.now() - this.savedAt);
        if (mode === 'refresh' || (mode === 'auto' && (!this.listing || age() >= CATALOG_TTL))) {
            await (this.refreshing ??= this.refreshCatalog().finally(() => {
                this.refreshing = undefined;
            }));
        }
        if (!this.listing) return null;
        const entries = pickEntries(
            this.listing.catalog.apps.filter(row => !row.id.startsWith('local.')),
            this.deps.target,
        );
        return { entries, revision: this.revision, ageMs: age() };
    }
    async catalog() {
        const result = await this.catalogSnapshot('refresh');
        if (!result) throw new Error('CATALOG_UNAVAILABLE');
        return result.entries;
    }
    private async prepareInstall(signal: AbortSignal) {
        // Stop waiting on cancellation without aborting a shared catalog request.
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
            const cancel = () => reject(signal.reason);
            signal.addEventListener('abort', cancel, { once: true });
            void this.catalogSnapshot('auto')
                .then(() => resolve(), reject)
                .finally(() => signal.removeEventListener('abort', cancel));
        });
    }
    async catalogMedia(revision?: number, force = false) {
        await this.ensureRestored();
        const listing = this.listing;
        if (!listing || (revision !== undefined && revision !== this.revision)) return [];
        if (revision !== undefined && !force && this.media) return this.media;
        if (this.loadingMedia) return this.loadingMedia;
        const load = async () => {
            try {
                const proof = await readMediaProof(this.deps.fetchAsset, listing.url);
                const media = decodeMedia(proof, this.deps.trust, listing.catalog, this.deps.target).filter(row => !row.id.startsWith('local.'));
                if (listing.catalog.revision !== this.revision || listing.url !== this.listing?.url) return [];
                this.media = media;
                await this.cache.write('media', { proof, url: listing.url, savedAt: Date.now() });
                return media;
            } catch {
                // A failed refresh must not erase a verified gallery for this revision.
                return revision === this.revision ? (this.media ?? []) : [];
            }
        };
        const pending = load().finally(() => {
            if (this.loadingMedia === pending) this.loadingMedia = undefined;
        });
        this.loadingMedia = pending;
        return pending;
    }
    async catalogScreenshot(input: ScreenshotRequest) {
        const { appId, sha256, index, url } = screenshotRequest.parse(input);
        await this.ensureRestored();
        const listing = this.listing;
        const entry = listing && pickEntries(listing.catalog.apps, this.deps.target).find(item => item.id === appId && item.sha256 === sha256);
        if (!entry || appId.startsWith('local.')) throw new Error('INVALID_REQUEST');
        const gallery = this.media?.find(item => item.id === appId && item.sha256 === sha256)?.screenshots;
        const expected = gallery?.length ? gallery[index] : index === 0 ? entry.screenshot : undefined;
        if (url !== expected) throw new Error('INVALID_REQUEST');
        return this.cache.screenshot(JSON.stringify([appId, entry.version, sha256, url]), url);
    }
    private async activate(id: string, next: RuntimeApp | undefined, check?: () => void) {
        const old = this.installed.get(id);
        this.switching.add(id);
        try {
            if (old) await this.deps.stop(id);
            check?.();
            if (next) this.checkDriver(next.manifest);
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
    async manage(action: AppAction, id: string, nativeApproved = false, check?: () => void) {
        return this.run(action, id, nativeApproved, check);
    }
    private async run(action: AppAction, id: string, nativeApproved: boolean, scope?: () => void, local?: ReturnType<LocalImports['claim']>) {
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
        const approval = this.trustRevision;
        const native = local ? local.candidate.manifest.type === 'datasource' : old?.source === 'local' && old.manifest.type === 'datasource';
        task.native = native && (action === 'install' || action === 'update' || action === 'rollback' || action === 'enable');
        const check = () => {
            scope?.();
            if (task.native && (!this.trusted || this.trustRevision !== approval || (action !== 'enable' && nativeApproved !== true))) throw new Error('NATIVE_TRUST_REQUIRED');
        };
        try {
            check();
            if (action === 'uninstall') {
                if (old) await this.activate(id, undefined);
                await rm(path.dirname(this.root(id, '0.0.0')), { recursive: true, force: true });
                return;
            }
            if (action === 'disable' || action === 'enable') {
                if (!old) throw new Error('APP_MISSING');
                const enabled = action === 'enable';
                if (old.enabled !== enabled) await this.activate(id, await this.load({ ...old.entry, enabled }), check);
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
                check();
                await this.deps.health(next.root, next.manifest, check);
                if (native) await this.load(next.entry);
                progress('finishing');
                await this.activate(id, next, check);
                return;
            }
            if (local) {
                progress('verifying');
                const { incoming, candidate } = local;
                const verified = await verifyLocal(incoming, this.deps.target);
                if (verified.contentSha256 !== candidate.contentSha256) throw new Error('VERIFICATION_FAILED');
                const { manifest, manifestDigest, contentSha256 } = verified;
                check();
                progress('installing');
                await this.deps.health(incoming, manifest, check).catch(() => {
                    check();
                    throw new Error('APP_HEALTH_FAILED');
                });
                check();
                if (native && (await verifyLocal(incoming, this.deps.target)).contentSha256 !== contentSha256) throw new Error('VERIFICATION_FAILED');
                progress('finishing');
                return await this.commit(
                    incoming,
                    verified,
                    {
                        source: 'local',
                        version: manifest.version,
                        manifestDigest,
                        contentSha256,
                        approvedAt: new Date().toISOString(),
                        nativeApproved: !!native,
                    },
                    check,
                );
            }
            if (id.startsWith('local.')) throw new Error('INVALID_REQUEST');
            signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(300000)]);
            progress('preparing');
            if (!this.listing) await this.prepareInstall(signal);
            signal.throwIfAborted();
            const listing = this.listing;
            const row = listing && pickEntries(listing.catalog.apps, this.deps.target).find(item => item.id === id && compatible(item, this.deps.target));
            if (!listing || !row) throw new Error('INCOMPATIBLE');
            if (old?.manifest.version === row.version) return;
            if (old && (old.manifest.publisher !== row.publisher || compareVersions(row.version, old.manifest.version) < 0)) throw new Error('VERIFICATION_FAILED');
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
                this.checkDriver(verified.manifest);
                await this.deps.health(incoming, verified.manifest, check).catch(() => {
                    throw new Error('APP_HEALTH_FAILED');
                });
                signal.throwIfAborted();
                progress('finishing', row.size, row.size);
                await this.commit(incoming, verified, { version: row.version, manifestDigest: verified.manifestDigest, proof: listing.proof }, check);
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
            if (local) await local.cleanup();
            this.jobs.delete(id);
            if (task.state) this.deps.notify({ type: 'settled', appId: id, error: failure });
        }
    }
    private async commit(incoming: string, { manifest, icon }: Pick<InstalledApp, 'manifest' | 'icon'>, active: Release, check: () => void) {
        const { id } = manifest;
        const old = this.installed.get(id);
        const root = this.root(id, active.version);
        await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
        check();
        // A pending installation may have been interrupted after the directory rename.
        if (existsSync(root)) await rm(root, { recursive: true, force: true });
        await rename(incoming, root);
        const entry: RecordEntry = { id, enabled: old?.enabled ?? true, active, previous: old?.entry.active };
        await this.activate(id, { root, manifest, icon, enabled: entry.enabled, entry, source: active.source }, check);
        const keep = [active.version, entry.previous?.version];
        // Activation is committed. Cleanup failures must not turn it into a failed installation.
        for (const child of await readdir(path.dirname(root)).catch(() => [])) {
            if (!keep.includes(child) && version.safeParse(child).success) await rm(this.root(id, child), { recursive: true, force: true }).catch(() => {});
        }
    }
}
