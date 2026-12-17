import type { AppSession } from '@getdory/app-protocol';

export type SnapshotSource = { table: string; version?: number };
type Tab = { tabId: string; userId: string; content: string; sources: SnapshotSource[] };
export type SnapshotDraft<T extends Tab, H> = { tabs: T[]; id: string; filter: string; history: H[]; expansion?: Map<string, boolean>; limit?: number };

// A view change may rotate the driver session without changing the authorized data source.
export function snapshotIdentity({ manifest, connection }: AppSession) {
    return JSON.stringify([manifest.id, manifest.version, connection.id, connection.configVersion]);
}

export function restoreSnapshotDraft<T extends Tab, H>(
    draft: SnapshotDraft<T, H> | null,
    sessionId: string,
    source: SnapshotSource,
    explicitSnapshot: boolean,
    makeTab: () => T,
): SnapshotDraft<T, H> {
    const tabs = draft?.tabs.map(tab => ({ ...tab, userId: sessionId })) ?? [];
    const previous = tabs.find(tab => tab.tabId === draft?.id);
    const matches = (tab: T) => tab.sources[0]?.table === source.table && tab.sources[0].version === source.version;
    // Sidebar navigation resumes the editor. A snapshot handoff focuses its own
    // tab, without replacing a draft or relabelling results from another version.
    let active = previous;
    if (explicitSnapshot && (!previous || !matches(previous))) active = tabs.find(matches);
    if (!active) {
        active = makeTab();
        tabs.push(active);
    }
    return { ...draft, tabs, id: active.tabId, filter: draft?.filter ?? '', history: draft?.history ?? [] };
}
