import type { ActionActorType, ActionContext, ActionDefinition, ActionPermissionPolicy, ActionPermissionRequirement, ActionRisk, ActionScope } from './types';
import { ActionError } from './errors';

const DEFAULT_SCOPE_ALIASES: Partial<Record<ActionScope, ActionScope[]>> = {
    'connections:read': ['read', 'write'],
    'query:read': ['read', 'write'],
    'schema:read': ['read', 'write', 'connections:read'],
    'tabs:read': ['read', 'write'],
    'saved_queries:read': ['read', 'write'],
    'monitoring:read': ['read', 'write'],
    'analysis:run': ['read', 'write'],
    'comparisons:read': ['read', 'write'],
    'knowledge:read': ['read', 'write'],
    'assets:read': ['read', 'write', 'query:read'],
    'connections:write': ['write'],
    'query:write': ['write'],
    'tabs:write': ['write'],
    'saved_queries:write': ['write'],
    'comparisons:write': ['write'],
    'knowledge:write': ['write'],
    'action:destructive': ['write', 'connections:write'],
};

export type ActionPermissionEvaluationOptions = {
    confirmationToken?: string | null;
};

export function hasActionScope(scopes: readonly ActionScope[], scope: ActionScope, aliases: Partial<Record<ActionScope, ActionScope[]>> = DEFAULT_SCOPE_ALIASES): boolean {
    if (scopes.includes(scope)) return true;

    for (const alias of aliases[scope] ?? []) {
        if (scopes.includes(alias)) return true;
    }

    return false;
}

type ActionAccessContract = {
    risk: ActionRisk;
    exposure: { actors: ActionActorType[] };
    permission: Omit<ActionPermissionPolicy, 'resource'>;
};

export function isAgentActor(type: ActionActorType) {
    return type === 'agent' || type === 'mcp';
}

export function actionPermissionsForActor(action: ActionAccessContract, type: ActionActorType): ActionPermissionRequirement[] {
    const permissions = action.permission.organization ?? [];
    return isAgentActor(type) ? [...permissions, ...(action.permission.agent?.organization ?? [])] : permissions;
}

export function actionScopesForActor(action: ActionAccessContract, type: ActionActorType): ActionScope[] {
    const scopes = new Set(action.permission.scopes);
    if (isAgentActor(type)) {
        for (const scope of action.permission.agent?.scopes ?? []) scopes.add(scope);
    }
    if (action.risk === 'destructive') scopes.add('action:destructive');
    return [...scopes];
}

export function actionRequiresConfirmationForActor(action: ActionAccessContract, type: ActionActorType): boolean {
    if (isAgentActor(type) && action.permission.agent?.requiresConfirmation) return true;
    return action.permission.confirmation?.required ?? (action.risk === 'destructive' && action.permission.destructive?.requireConfirmation !== false);
}

export function missingActionPermissions(action: ActionAccessContract, type: ActionActorType, access: ActionContext['access']) {
    return actionPermissionsForActor(action, type).filter(requirement => {
        const resource = access.permissions[requirement.resource] as Record<string, boolean> | undefined;
        return !access.isMember || !resource?.[requirement.action];
    });
}

export function missingActionScopes(action: ActionAccessContract, type: ActionActorType, scopes: readonly ActionScope[]) {
    const aliases = { ...DEFAULT_SCOPE_ALIASES, ...action.permission.scopeAliases };
    return actionScopesForActor(action, type).filter(scope => !hasActionScope(scopes, scope, aliases));
}

// Catalog and execution use the same preflight. Resource checks still require parsed input and live state.
export function getActionAvailability(ctx: Pick<ActionContext, 'actor' | 'access'>, action: ActionAccessContract) {
    const actorAllowed = action.exposure.actors.includes(ctx.actor.type);
    const missingOrganizationPermissions = missingActionPermissions(action, ctx.actor.type, ctx.access);
    const missingScopes = missingActionScopes(action, ctx.actor.type, ctx.actor.scopes);
    return {
        actorAllowed,
        missingOrganizationPermissions,
        missingScopes,
        runnable: actorAllowed && missingOrganizationPermissions.length === 0 && missingScopes.length === 0,
    };
}

export async function assertActionAllowed(ctx: ActionContext<any>, action: ActionDefinition<any, any, any>, input: unknown, options: ActionPermissionEvaluationOptions = {}) {
    const availability = getActionAvailability(ctx, action);
    if (!availability.actorAllowed) {
        throw new ActionError('ACTION_ACTOR_NOT_ALLOWED', `Actor type "${ctx.actor.type}" is not allowed to execute action "${action.id}".`, { status: 403 });
    }

    const [requirement] = availability.missingOrganizationPermissions;
    if (requirement) {
        throw new ActionError('ACTION_FORBIDDEN', `Missing permission ${requirement.resource}:${requirement.action} for action "${action.id}".`, {
            status: 403,
            details: requirement,
        });
    }

    const [scope] = availability.missingScopes;
    if (scope) {
        throw new ActionError('ACTION_SCOPE_MISSING', `Missing action scope "${scope}" for action "${action.id}".`, { status: 403, details: { scope } });
    }

    if (action.permission.resource) {
        try {
            await action.permission.resource(ctx, input);
        } catch (error) {
            if (error instanceof ActionError) throw error;
            throw new ActionError('ACTION_RESOURCE_FORBIDDEN', error instanceof Error ? error.message : `Resource gate rejected action "${action.id}".`, {
                status: 403,
                cause: error,
            });
        }
    }

    if (action.risk === 'write' && action.permission.confirmation?.required === undefined) {
        throw new ActionError('ACTION_CONFIRMATION_POLICY_MISSING', `Write action "${action.id}" must explicitly declare its confirmation policy.`, {
            status: 500,
            details: { actionId: action.id },
        });
    }

    if (actionRequiresConfirmationForActor(action, ctx.actor.type) && !options.confirmationToken) {
        throw new ActionError('ACTION_CONFIRMATION_REQUIRED', `Action "${action.id}" requires confirmation.`, {
            status: 403,
            details: { actionId: action.id },
        });
    }
}
