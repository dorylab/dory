import { getRuntimeForServer } from '@dory/shared/runtime';
import { includesSources } from '@dory/shared/types/source-scope';
import type { OrganizationAccess } from '../authz/types';

export function allowsSource(access: OrganizationAccess | null, id: string, level: 'read' | 'write' = 'read') {
    return !!access?.isMember && includesSources(access.sourceScope, [id], level);
}

export function appPermissions(access: OrganizationAccess | null) {
    const permissions = access?.permissions;
    const browse = !!(access?.isMember && permissions?.workspace.read);
    const read = !!(browse && access?.sourceScope !== undefined && permissions?.connection.read && permissions.data.read);
    // A bounded role could otherwise test an ungranted directory or change a
    // permitted source to point to a different team's resource.
    const unrestricted = read && access?.sourceScope === null;
    const create = !!(unrestricted && permissions?.connection.create);
    const update = !!(unrestricted && permissions?.connection.update);
    return {
        browse,
        dockerAdmin: browse && getRuntimeForServer() === 'docker' && (access?.role === 'admin' || access?.role === 'owner'),
        sqlRead: !!(read && permissions?.sql?.read),
        read,
        create,
        bind: create || update,
        canWriteSql: (id: string) => !!(read && permissions?.sql?.read && permissions.sql.write && allowsSource(access, id, 'write')),
        canRead: (id: string) => read && allowsSource(access, id),
        canUpdate: (id: string) => update && allowsSource(access, id, 'write'),
        canDelete: (id: string) => !!(read && permissions?.connection.delete && allowsSource(access, id, 'write')),
    };
}
