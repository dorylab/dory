import type { AppCapability } from '@getdory/app-protocol';

export const capabilityLabels = {
    'schema.read': 'schemaRead',
    'data.read': 'dataRead',
    'data.aggregate': 'aggregate',
    'views.manage': 'manageViews',
    'workspace.openSqlConsole': 'openConsole',
    'catalog.list': 'listTables',
    'data.scan': 'dataScan',
    'data.query': 'dataQuery',
    'data.insert': 'dataInsert',
    'data.update': 'dataUpdate',
    'data.delete': 'dataDelete',
    'data.snapshots': 'dataSnapshots',
    'catalog.databases': 'listDatabases',
    'sql.execute': 'executeRemoteSql',
    'sql.write': 'writeRemoteSql',
    'sql.query': 'querySql',
} as const satisfies Record<AppCapability, string>;
