import { HOST_API, type AppSnapshot, type CatalogEntry, type InstalledApp } from '@dory/app-protocol';

export type AppListing = {
    id: string;
    installed?: InstalledApp;
    release?: CatalogEntry;
    compatible: boolean;
};

export function catalogListings({ installed, platform, arch }: AppSnapshot, catalog: CatalogEntry[], installedOnly: boolean) {
    const entries = new Map<string, AppListing>();
    for (const local of installed) entries.set(local.manifest.id, { id: local.manifest.id, installed: local, compatible: false });
    for (const release of catalog) {
        const entry = entries.get(release.id);
        if ((installedOnly && !entry) || entry?.compatible) continue;
        const compatible = release.platform === platform && release.arch === arch && release.hostApi === HOST_API;
        entries.set(release.id, { id: release.id, installed: entry?.installed, release, compatible });
    }
    return [...entries.values()];
}

export function isUpdateAvailable(installed: string, candidate: string) {
    const current = installed.split('.').map(Number);
    const next = candidate.split('.').map(Number);
    const index = current.findIndex((part, i) => part !== next[i]);
    return index >= 0 && next[index] > current[index];
}
