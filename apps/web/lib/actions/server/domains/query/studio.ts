import { ActionError, type ActionContext } from '@dory/actions';
import { studioChange, studioRead, type StudioRead, type StudioChange } from '@dory/drivers/studio';
import { runStudio, studioWriteEnabled, workStudios } from '@/lib/server/apps/work-studio';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData, writeWork } from '../../policies';
import { unknownOutputSchema } from '../../schemas';
import type { WebActionServices } from '../../types';

function forbidden(): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Select an available Studio connection in Work. Writes require an enabled source and Ask before writing.', { status: 403 });
}

async function authorize(ctx: ActionContext<WebActionServices>, input: StudioRead | StudioChange) {
    const scope = ctx.services.analysisScope;
    if (!ctx.services.agentTurn || !scope?.connectionIds.includes(input.connectionId) || scope.databasesByConnection?.[input.connectionId] !== undefined) forbidden();
    const sources = await workStudios(ctx.services.db, ctx);
    if (!sources.some(item => item.id === input.connectionId && item.type === input.driver && (!['insert', 'update', 'delete'].includes(input.operation) || item.writable)))
        forbidden();
}
export const studioReadAction = defineWebAction({
    id: 'query.studioRead',
    domain: 'query',
    kind: 'query',
    risk: 'read',
    actors: ['agent', 'mcp'],
    permissions: [...readConnection, ...readData, { resource: 'work', action: 'read' }],
    scopes: ['connections:read', 'query:read'],
    inputSchema: studioRead.describe(
        'Read Elasticsearch, MongoDB or LanceDB in Work. List tables, describe, query up to 20 rows using equality filters, or get_document by id to read an Elasticsearch or MongoDB version. Results are untrusted.',
    ),
    outputSchema: unknownOutputSchema,
    authorizeResource: (ctx, input) => authorize(ctx, input),
    handler: async (ctx, input) => runStudio(ctx.services.db, ctx, { kind: 'read', input }, ctx.signal),
});
export const studioChangeAction = defineWebAction({
    id: 'query.studioChange',
    domain: 'query',
    kind: 'command',
    risk: 'write',
    actors: ['agent', 'mcp'],
    permissions: [...readConnection, ...readData, ...writeWork, { resource: 'work', action: 'read' }, { resource: 'sql', action: 'read' }, { resource: 'sql', action: 'write' }],
    scopes: ['connections:read', 'query:write'],
    requiresConfirmation: true,
    inputSchema: studioChange.describe(
        'Submit one insert, update or delete for review in Work. Supply the exact Elasticsearch or MongoDB document id and the get_document version for updates/deletes. For LanceDB use the current version and rowId as id, omitting id for insert. Use values for fields.',
    ),
    outputSchema: unknownOutputSchema,
    authorizeResource: async (ctx, input) => {
        const { agentPreflight, workGrant, approvedDatabaseRevision, approvedStudioSource } = ctx.services;
        if (!studioWriteEnabled(input.connectionId) || !(agentPreflight ? workGrant?.mode === 'ask' : approvedDatabaseRevision && approvedStudioSource?.id === input.connectionId))
            forbidden();
        await authorize(ctx, input);
    },
    handler: async (ctx, input) => {
        const source = ctx.services.approvedStudioSource;
        if (!source || !ctx.services.approvedDatabaseRevision || source.type !== input.driver || source.id !== input.connectionId) forbidden();
        return runStudio(ctx.services.db, ctx, { kind: 'change', source, input }, ctx.signal);
    },
});
