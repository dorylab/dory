import { isConnectionDriverType } from '@dory/drivers/core/driver-types';
import {
    supportsBackend,
    supportsApiVersion,
    supportsHostVersion,
    type AppEvent,
    type AppJob,
    type AppSnapshot,
    type CatalogEntry,
    type CatalogMedia,
    type InstalledApp,
} from '@getdory/app-protocol';

export type AppListing = {
    id: string;
    installed?: InstalledApp;
    release?: CatalogEntry;
    compatible: boolean;
    driverConflict?: boolean;
    media?: CatalogMedia;
};

export function catalogListings({ installed, platform, arch, capabilities }: AppSnapshot, catalog: CatalogEntry[], installedOnly: boolean, media: CatalogMedia[] = []) {
    const entries = new Map<string, AppListing>();
    const drivers = new Map<string, string>();
    for (const local of installed) {
        const { manifest } = local;
        entries.set(manifest.id, { id: manifest.id, installed: local, compatible: false });
        // Disabled drivers still reserve their ID in the app host.
        if (manifest.type === 'datasource') drivers.set(manifest.driver.id.toLowerCase(), manifest.id);
    }
    const supported = (platform === 'darwin' && arch === 'arm64') || (capabilities?.runtime === 'server' && platform === 'linux' && (arch === 'x64' || arch === 'arm64'));
    for (const release of catalog) {
        const entry = entries.get(release.id);
        if (release.id.startsWith('local.') || entry?.installed?.source === 'local' || (installedOnly && !entry) || entry?.compatible) continue;
        const compatible =
            supported &&
            capabilities?.runtime !== 'disabled' &&
            (release.type !== 'datasource' || !isConnectionDriverType(release.driverId.toLowerCase())) &&
            release.platform === platform &&
            release.arch === arch &&
            supportsHostVersion(release.minHostVersion) &&
            (release.apiVersion !== 2 || (release.type === 'datasource' && !release.backend)) &&
            supportsApiVersion(release.apiVersion) &&
            supportsBackend(release.backend);
        const listing: AppListing = { id: release.id, installed: entry?.installed, release, compatible };
        const owner = release.type === 'datasource' && drivers.get(release.driverId.toLowerCase());
        if (owner && owner !== release.id) listing.driverConflict = true;
        entries.set(release.id, listing);
    }
    for (const assets of media) {
        const entry = entries.get(assets.id);
        if (entry?.release?.sha256 === assets.sha256) entry.media = assets;
    }
    return [...entries.values()];
}

export function datasourceListings(listings: AppListing[]) {
    return listings.flatMap(item => {
        const source = item.installed?.manifest ?? item.release;
        if (source?.type !== 'datasource' || (!item.installed && !item.compatible)) return [];
        const driver = 'driver' in source ? source.driver : { id: source.driverId, name: source.driverName };
        return [{ item, label: driver.name, driverId: driver.id, appName: source.name }];
    });
}

export function isUpdateAvailable(installed: string, candidate: string) {
    const current = installed.split('.').map(Number);
    const next = candidate.split('.').map(Number);
    const index = current.findIndex((part, i) => part !== next[i]);
    return index >= 0 && next[index] > current[index];
}

export function appScreenshots({ release, media }: AppListing) {
    if (media?.screenshots.length) return media.screenshots;
    return release?.screenshot ? [release.screenshot] : [];
}

export function installStatus(job: AppJob) {
    if (job.phase !== 'downloading') return { phase: job.phase };
    if (!job.total) return { phase: 'preparing' as const };
    if (job.received >= job.total) return { phase: 'verifying' as const };
    return { phase: job.phase, percent: Math.floor((100 * job.received) / job.total) };
}

export function applyJobEvent(jobs: AppJob[] = [], event: Extract<AppEvent, { type: 'job' | 'settled' }>) {
    const id = event.type === 'job' ? event.job.appId : event.appId;
    const remaining = jobs.filter(job => job.appId !== id);
    if (event.type === 'job') remaining.push(event.job);
    return remaining;
}
