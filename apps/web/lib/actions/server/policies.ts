import type { ActionAuditPolicy, ActionId, ActionPermissionRequirement } from '@dory/actions';
import type { WebActionServices } from './types';

export const readWorkspace: ActionPermissionRequirement[] = [{ resource: 'workspace', action: 'read' }];
export const writeWorkspace: ActionPermissionRequirement[] = [{ resource: 'workspace', action: 'write' }];
export const writeWork: ActionPermissionRequirement[] = [{ resource: 'work', action: 'write' }];
export const readReport: ActionPermissionRequirement[] = [{ resource: 'report', action: 'read' }];
export const writeReport: ActionPermissionRequirement[] = [{ resource: 'report', action: 'write' }];
export const readComparison: ActionPermissionRequirement[] = [{ resource: 'comparison', action: 'read' }];
export const writeComparison: ActionPermissionRequirement[] = [{ resource: 'comparison', action: 'write' }];
export const readArtifact: ActionPermissionRequirement[] = [{ resource: 'artifact', action: 'read' }];
export const writeArtifact: ActionPermissionRequirement[] = [{ resource: 'artifact', action: 'write' }];
export const readConnection: ActionPermissionRequirement[] = [
    { resource: 'workspace', action: 'read' },
    { resource: 'connection', action: 'read' },
];
export const createConnection: ActionPermissionRequirement[] = [
    { resource: 'workspace', action: 'write' },
    { resource: 'connection', action: 'create' },
];
export const updateConnection: ActionPermissionRequirement[] = [
    { resource: 'workspace', action: 'write' },
    { resource: 'connection', action: 'update' },
];
export const deleteConnection: ActionPermissionRequirement[] = [
    { resource: 'workspace', action: 'write' },
    { resource: 'connection', action: 'delete' },
];

export const readData: ActionPermissionRequirement[] = [{ resource: 'data', action: 'read' }];
export const readKnowledge: ActionPermissionRequirement[] = [{ resource: 'knowledge', action: 'read' }];
export const writeKnowledge: ActionPermissionRequirement[] = [{ resource: 'knowledge', action: 'write' }];

const operationRequirements: Partial<Record<ActionId, ActionPermissionRequirement[]>> = {
    'query.readOnlyExecute': [{ resource: 'sql', action: 'read' }],
    'query.execute': [{ resource: 'sql', action: 'write' }],
    'query.cancel': [{ resource: 'sql', action: 'read' }],
    'query.auditSearch': [{ resource: 'audit', action: 'read' }],
    'report.workspace.execute': [
        { resource: 'report', action: 'read' },
        { resource: 'sql', action: 'read' },
    ],
    'table.commitUpdates': [{ resource: 'sql', action: 'write' }],
    'schema.renameTable': [{ resource: 'sql', action: 'write' }],
    'schema.getMonitoringSummary': [{ resource: 'monitoring', action: 'read' }],
    'connection.test': [{ resource: 'connection', action: 'create' }],
    'resultSet.export.create': [{ resource: 'exports', action: 'run' }],
    'table.export.create': [
        { resource: 'exports', action: 'run' },
        { resource: 'data', action: 'read' },
    ],
    'table.export.cancel': [{ resource: 'exports', action: 'run' }],
    'table.export.list': [{ resource: 'exports', action: 'run' }],
    'comparison.run.create': [
        { resource: 'comparison', action: 'write' },
        { resource: 'data', action: 'read' },
    ],
    'migration.execute': [
        { resource: 'sql', action: 'write' },
        { resource: 'data', action: 'read' },
    ],
};

export function actionRequirements(id: ActionId, permissions: ActionPermissionRequirement[]) {
    return operationRequirements[id] ?? permissions;
}

export function defaultActionAuditPolicy(domain: string): ActionAuditPolicy<any, any, WebActionServices> {
    if (domain === 'query') {
        return {
            sourceByActor: {
                user: 'user_sql_console',
                agent: 'ai_sql_runner',
                mcp: 'mcp_sql_runner',
                automation: 'automation_sql',
            },
            allowInputFields: ['connectionId', 'identityId', 'database', 'sessionId', 'tabId', 'source'],
        };
    }

    if (domain === 'table') {
        return {
            sourceByActor: {
                user: 'user_table_preview',
                agent: 'ai_table_preview',
                mcp: 'mcp_table_preview',
                automation: 'automation_schema_metadata',
            },
            allowInputFields: ['connectionId', 'identityId', 'database', 'table', 'limit'],
        };
    }

    return {
        sourceByActor: {
            user: 'dory_schema_metadata',
            agent: 'ai_schema_metadata',
            mcp: 'mcp_schema_metadata',
            automation: 'automation_schema_metadata',
        },
        allowInputFields: ['connectionId', 'identityId', 'database', 'schema', 'table', 'id'],
    };
}
