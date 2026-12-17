import { z } from 'zod';
import type { SavedQueryItem } from './saved-queries-sidebar';

const sources = z
    .array(z.object({ table: z.string().min(1).max(512), version: z.int().positive() }))
    .min(1)
    .max(4)
    .refine(rows => new Set(rows.map(row => row.table)).size === rows.length);

export type SnapshotEntry = { sql: string; sources: z.infer<typeof sources>; title?: string; description?: string };
type Query = Pick<SavedQueryItem, 'connectionId' | 'sqlText' | 'context' | 'title'>;

export function snapshotQueryContext(entry: SnapshotEntry) {
    return { snapshotSources: entry.sources.map(({ table, version }) => ({ table, version })) };
}

// Opening a query must never silently fall back to the latest version or the
// tables of the currently active tab when persisted metadata is missing.
export function restoreSnapshotQuery(item: Query, connectionId: string): SnapshotEntry | null {
    if (item.connectionId != null && item.connectionId !== connectionId) return null;
    const pinned = sources.safeParse(item.context?.snapshotSources);
    if (!pinned.success) return null;
    return { sql: item.sqlText, title: item.title, sources: pinned.data };
}

export function sameSnapshotQuery(entry: SnapshotEntry, other: SnapshotEntry | null) {
    return (
        other !== null &&
        entry.sql.trim() === other.sql.trim() &&
        entry.sources.length === other.sources.length &&
        entry.sources.every(({ table, version }, index) => table === other.sources[index].table && version === other.sources[index].version)
    );
}
