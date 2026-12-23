import type { ActionAccess, ActionActorType, ActionDefinition, ActionScope } from './types';
import { DEFAULT_ACTION_PROJECTION_BY_ACTOR } from './types';
import type { ActionRegistry } from './registry';
import { isAgentActor, missingActionPermissions, missingActionScopes } from './permissions';

export type McpActionTool = {
    action: ActionDefinition<any, any, any>;
    name: string;
    title: string;
    description: string;
    inputSchema: ActionDefinition<any, any, any>['inputSchema'];
    outputSchema: ActionDefinition<any, any, any>['outputSchema'];
};

export type ListMcpActionsOptions = {
    scopes?: readonly ActionScope[] | null;
    access?: ActionAccess | null;
};

function isActionVisibleToActor(action: ActionDefinition<any, any, any>, actorType: ActionActorType, options: ListMcpActionsOptions) {
    if (action.exposure.mcp?.exposed === false) return false;
    if (!action.exposure.mcp) return false;
    if (!action.exposure.actors.includes(actorType)) return false;

    if (options.scopes && missingActionScopes(action, actorType, options.scopes).length) return false;
    if (options.access && missingActionPermissions(action, actorType, options.access).length) return false;

    return true;
}

export function listMcpActions(registry: ActionRegistry<any>, actorType: ActionActorType = 'mcp', options: ListMcpActionsOptions = {}): McpActionTool[] {
    const projection = DEFAULT_ACTION_PROJECTION_BY_ACTOR[actorType];
    return registry
        .list()
        .filter(action => isActionVisibleToActor(action, actorType, options))
        .map(action => ({
            action,
            name: action.exposure.mcp!.name,
            title: action.exposure.mcp!.title,
            description: action.exposure.mcp!.description,
            inputSchema: action.inputSchema,
            outputSchema:
                action.exposure.projections?.[isAgentActor(actorType) ? projection : (action.exposure.defaultProjection?.[actorType] ?? projection)]?.schema ?? action.outputSchema,
        }));
}
