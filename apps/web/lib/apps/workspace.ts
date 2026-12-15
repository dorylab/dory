import { canOpenView, type AppSession, type ViewState } from '@getdory/app-protocol';
import { createSerializer, parseAsString } from 'nuqs/server';

import { devPath } from './development';
import { connectionAppPath } from './navigation';

const serializeTable = createSerializer({ table: parseAsString });

export function workspaceTable(value: unknown) {
    return typeof value === 'string' && value.length > 0 && value.length <= 1024 ? value : undefined;
}

// A deep link may select a different table. Never apply the old table's record, cursor or scroll offset to it.
export function restoreViewState(saved: ViewState, table: string | null): ViewState {
    const target = workspaceTable(table);
    return target && target !== saved.table ? { table: target } : saved;
}

export function viewTarget(organization: string, session: AppSession, id: string, table?: string, devId?: string) {
    const view = session.manifest.workspace.views.find(v => v.id === id || ('builtin' in v && v.builtin === id));
    if (!view || !canOpenView(view, session)) throw new Error('FORBIDDEN');
    const root = '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(session.connection.id);
    const pathname = devId
        ? devPath(organization, devId, view.id)
        : session.manifest.type === 'connection'
          ? connectionAppPath(organization, session.connection.id, session.manifest, view.id)
          : 'path' in view
            ? root + '/apps/' + encodeURIComponent(view.id)
            : root + '/explorer';
    return { pathname, url: serializeTable(pathname, { table: workspaceTable(table) ?? null }), view };
}
