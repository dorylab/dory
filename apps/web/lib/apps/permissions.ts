import type { AppCapability } from '@getdory/app-protocol';

export const capabilityLabels = {
    'schema.read': 'schemaRead',
    'data.read': 'dataRead',
    'data.aggregate': 'aggregate',
    'views.manage': 'manageViews',
    'workspace.openSqlConsole': 'openConsole',
    'catalog.list': 'listTables',
    'data.scan': 'dataScan',
    'catalog.databases': 'listDatabases',
    'sql.execute': 'executeRemoteSql',
    'sql.write': 'writeRemoteSql',
    'sql.query': 'querySql',
} as const satisfies Record<AppCapability, string>;
