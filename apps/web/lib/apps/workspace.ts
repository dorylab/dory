import { canOpenView, type AppSession } from '@dory/app-protocol';
import { createSerializer, parseAsString } from 'nuqs/server';

const serializeTable = createSerializer({ table: parseAsString });

export function viewTarget(organization: string, session: AppSession, id: string, table?: string) {
    const view = session.manifest.workspace.views.find(v => v.id === id || ('builtin' in v && v.builtin === id));
    if (!view || !canOpenView(view, session)) throw new Error('FORBIDDEN');
    const root = '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(session.connection.id);
    if ('builtin' in view) {
        if (view.builtin !== 'dory.explorer') throw new Error('FORBIDDEN');
        return { url: serializeTable(root + '/explorer', { table: table ?? null }), view };
    }
    return { url: root + '/apps/' + encodeURIComponent(view.id), view };
}
