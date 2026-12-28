import { atom, type createStore } from 'jotai/vanilla';
import type { SQLTab } from '@dory/shared/types/tabs';
import type { SqlConsoleResultSnapshot } from '@/lib/client/sql-console-result-snapshot';
import type { SnapshotDraft, SnapshotSource as Source } from './snapshot-draft';
import type { HistoryEntry } from './sql-source';

export type QueryTab = Extract<SQLTab, { tabType: 'sql' }> & { sources: Source[]; output?: SqlConsoleResultSnapshot };
export type Draft = SnapshotDraft<QueryTab, HistoryEntry>;

export const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export const defaultSql = (table: string) => 'SELECT *\nFROM ' + quote(table) + '\nLIMIT 100';
export const titleFor = (sources: Source[]) => {
    const { table, version } = sources[0];
    return table + (version ? ' · v' + version : '') + (sources.length > 1 ? ' +' + (sources.length - 1) : '');
};
export function isSnapshotTab(tab: SQLTab): tab is QueryTab {
    return tab.tabType === 'sql' && 'sources' in tab && Array.isArray(tab.sources) && tab.sources.length > 0;
}

// Keep the native tab model in RAM. Versions are never recovered from browser
// storage or inferred from a different tab when dispatching a query.
export function createSnapshotBinding(initial: Draft, connectionId: string, source: Source, store: ReturnType<typeof createStore>) {
    const tabsAtom = atom<Record<string, SQLTab[]>>({ [connectionId]: initial.tabs.map(({ output: _output, ...tab }) => tab) });
    const activeAtom = atom<Record<string, string>>({ [connectionId]: initial.id });
    const sessions: Record<string, string> = {};
    const results: Record<string, SqlConsoleResultSnapshot> = {};
    for (const { tabId, output } of initial.tabs) {
        if (!output || output.session.status === 'running') continue;
        sessions[tabId] = output.session.sessionId;
        results[output.session.sessionId] = output;
    }
    const getTab = (id: string) => store.get(tabsAtom)[connectionId].find((tab): tab is QueryTab => tab.tabId === id && isSnapshotTab(tab));
    return {
        initial,
        tabsAtom,
        activeAtom,
        sessions,
        results,
        pinned(id: string) {
            const sources = getTab(id)?.sources;
            return sources?.every((s): s is Required<Source> => s.version !== undefined) ? sources : [];
        },
        newTab(id: string, payload?: { sources?: Source[]; tabName?: string; content?: string }) {
            const sources = payload?.sources ?? getTab(id)?.sources ?? [source];
            return { sources, tabName: payload?.tabName ?? titleFor(sources), content: payload?.content ?? defaultSql(sources[0].table) };
        },
        bind(id: string, sources: Source[]) {
            store.set(tabsAtom, old => ({
                ...old,
                [connectionId]: old[connectionId].map(tab =>
                    tab.tabId === id && isSnapshotTab(tab) ? { ...tab, sources, tabName: tab.nameEdited ? tab.tabName : titleFor(sources) } : tab,
                ),
            }));
        },
    };
}
export type SnapshotBinding = ReturnType<typeof createSnapshotBinding>;
