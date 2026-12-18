import { supportsBackend, supportsApiVersion, type AppEvent, type AppJob, type AppSnapshot, type CatalogEntry, type CatalogMedia, type InstalledApp } from '@getdory/app-protocol';

export type AppListing = {
    id: string;
    installed?: InstalledApp;
    release?: CatalogEntry;
    compatible: boolean;
    media?: CatalogMedia;
};

export function catalogListings({ installed, platform, arch }: AppSnapshot, catalog: CatalogEntry[], installedOnly: boolean, media: CatalogMedia[] = []) {
    const entries = new Map<string, AppListing>();
    for (const local of installed) entries.set(local.manifest.id, { id: local.manifest.id, installed: local, compatible: false });
    for (const release of catalog) {
        const entry = entries.get(release.id);
        if (release.id.startsWith('local.') || entry?.installed?.source === 'local' || (installedOnly && !entry) || entry?.compatible) continue;
        const compatible =
            release.platform === platform &&
            release.arch === arch &&
            (release.apiVersion !== 2 || (release.type === 'datasource' && !release.backend)) &&
            supportsApiVersion(release.apiVersion) &&
            supportsBackend(release.backend);
        entries.set(release.id, { id: release.id, installed: entry?.installed, release, compatible });
    }
    for (const assets of media) {
        const entry = entries.get(assets.id);
        if (entry?.release?.sha256 === assets.sha256) entry.media = assets;
    }
    return [...entries.values()];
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
