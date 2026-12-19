import { canOpenSessionView, hasNativeExplorerEntry, hasSnapshotConsole, type Manifest, type AppSession, type ViewState } from '@getdory/app-protocol';
import { createSerializer, parseAsBoolean, parseAsInteger, parseAsString } from 'nuqs/server';

import { devPath } from './development';
import { connectionAppPath, standalonePath } from './navigation';

const serializeTable = createSerializer({ database: parseAsString, table: parseAsString, version: parseAsInteger });

const serializeEntry = createSerializer({ launch: parseAsBoolean });

// Only an "open connection" action may prefer a builtin. Explicit links to the
// local default page (including old bookmarks) must continue to open that page.
export function workspaceEntry(path: string, manifest?: Manifest) {
    if (
        manifest &&
        (manifest.type !== 'datasource' ||
            hasNativeExplorerEntry(manifest) ||
            manifest.workspace.mode !== 'composed' ||
            !manifest.workspace.views.some(view => 'builtin' in view && view.builtin === 'dory.sql-console'))
    )
        return path;
    return serializeEntry(path, { launch: true });
}

export function initialWorkspaceTarget(organization: string, session: AppSession, viewId: string, devId?: string) {
    const { workspace } = session.manifest;
    if (workspace.mode !== 'composed' || viewId !== workspace.defaultView || !hasSnapshotConsole(session)) return null;
    return viewTarget(organization, session, 'dory.sql-console', undefined, devId).url;
}

export function workspaceTable(value: unknown) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024 ? value : undefined;
}

// A deep link may select a different table. Never apply the old table's record, cursor or scroll offset to it.
export function restoreViewState(saved: ViewState, table: string | null): ViewState {
    const target = workspaceTable(table);
    return target && target !== saved.table ? { table: target } : saved;
}

export function viewTarget(organization: string, session: AppSession, id: string, table?: string, devId?: string, version?: number, database?: string) {
    const view = session.manifest.workspace.views.find(v => v.id === id || ('builtin' in v && v.builtin === id));
    if (!view || !canOpenSessionView(view, session)) throw new Error('FORBIDDEN');
    const sql = 'builtin' in view && view.builtin === 'dory.sql-console';
    const root = '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(session.connection.id);
    const pathname = devId
        ? devPath(organization, devId, view.id)
        : session.standalone
          ? standalonePath(organization, session.manifest.id, view.id)
          : session.manifest.type === 'connection'
            ? connectionAppPath(organization, session.connection.id, session.manifest, view.id)
            : 'path' in view
              ? root + '/apps/' + encodeURIComponent(view.id)
              : root + (sql ? '/sql-console' : '/explorer');
    return {
        pathname,
        url: serializeTable(pathname, { database: workspaceTable(database) ?? null, table: workspaceTable(table) ?? null, version: sql && table ? (version ?? null) : null }),
        view,
    };
}
