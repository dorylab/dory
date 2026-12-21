import { authorizeSourceAction } from './source-access';
import { defineAction } from '@dory/actions';
import type {
    ActionActorType,
    ActionAuditPolicy,
    ActionDefinition,
    ActionDesktopAuthMode,
    ActionExposurePolicy,
    ActionId,
    ActionMcpMetadata,
    ActionPermissionRequirement,
} from '@dory/actions';
import type { z } from 'zod';

import { actionRequirements, defaultActionAuditPolicy } from './policies';
import type { WebActionServices } from './types';

export type WebActionRegistration<TInput, TOutput> = Omit<
    ActionDefinition<TInput, TOutput, WebActionServices>,
    'version' | 'outputSchema' | 'permission' | 'exposure' | 'audit'
> & {
    outputSchema: z.ZodType<TOutput>;
    permissions?: ActionPermissionRequirement[];
    authorizeResource?: ActionDefinition<TInput, TOutput, WebActionServices>['permission']['resource'];
    scopes?: string[];
    scopeAliases?: Record<string, string[]>;
    actors: ActionActorType[];
    mcp?: ActionMcpMetadata;
    requiresConfirmation?: boolean;
    defaultProjection?: ActionExposurePolicy<TOutput, WebActionServices>['defaultProjection'];
    projections?: ActionExposurePolicy<TOutput, WebActionServices>['projections'];
    audit?: ActionAuditPolicy<TInput, TOutput, WebActionServices>;
    desktopAuth?: ActionDesktopAuthMode;
};

const LOCAL_WORKSPACE_ACTION_IDS = new Set<ActionId>([
    'chart.buildChartProfile',
    'chart.buildResultContext',
    'query.cancel',
    'query.execute',
    'query.resultSet.viewState.update',
    'query.resultSets.list',
    'query.session.get',
    'query.readOnlyExecute',
    'resultSet.chart.read',
    'resultSet.export.create',
    'resultSet.profile.read',
    'resultSet.rows.read',
]);

function getDefaultDesktopAuthMode(action: Pick<ActionDefinition<unknown, unknown, WebActionServices>, 'id' | 'domain'>): ActionDesktopAuthMode {
    if (LOCAL_WORKSPACE_ACTION_IDS.has(action.id)) {
        return 'local-workspace';
    }

    if (['connection', 'tab', 'savedQuery', 'schema', 'table', 'resultSet', 'artifact', 'comparison', 'knowledge', 'catalog', 'work', 'report', 'migration'].includes(action.domain)) {
        return 'local-workspace';
    }

    return 'cloud-required';
}

export function defineWebAction<TInput, TOutput>(action: WebActionRegistration<TInput, TOutput>) {
    const {
        outputSchema,
        permissions,
        authorizeResource,
        scopes,
        scopeAliases,
        actors,
        mcp,
        requiresConfirmation,
        defaultProjection,
        projections,
        audit,
        desktopAuth,
        ...definition
    } = action;
    if (definition.risk === 'write' && typeof requiresConfirmation !== 'boolean') {
        throw new Error(`Write action "${definition.id}" must explicitly declare requiresConfirmation.`);
    }

    return defineAction({
        ...definition,
        version: 1,
        outputSchema,
        permission: {
            organization: actionRequirements(definition.id, permissions ?? []),
            resource: async (ctx, input) => {
                await authorizeSourceAction(ctx, definition.id, input);
                await authorizeResource?.(ctx, input);
            },
            scopes: scopes ?? [],
            scopeAliases,
            confirmation:
                typeof requiresConfirmation === 'boolean'
                    ? {
                          required: requiresConfirmation,
                      }
                    : undefined,
            destructive: definition.risk === 'destructive' ? { requireConfirmation: true } : undefined,
        },
        exposure: {
            actors,
            mcp,
            defaultProjection,
            projections,
        },
        audit: audit ?? defaultActionAuditPolicy(definition.domain),
        desktopAuth: desktopAuth ?? getDefaultDesktopAuthMode(definition),
    });
}
