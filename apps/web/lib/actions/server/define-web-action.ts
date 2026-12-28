import { defineAction, isAgentActor } from '@dory/actions';
import type {
    ActionActorType,
    ActionAuditPolicy,
    ActionDefinition,
    ActionDesktopAuthMode,
    ActionExposurePolicy,
    ActionId,
    ActionMcpMetadata,
    ActionPermissionRequirement,
    ActionProjectionDefinition,
} from '@dory/actions';
import { z } from 'zod';

import { agentPermissionChecks, authorizeAgentResource, getAgentActionPolicy, scopeKnowledgeContext } from './agent-policy';
import { actionRequirements, defaultActionAuditPolicy } from './policies';
import { projectConnectionGetForTools } from './projections';
import { connectionGetToolOutputSchema } from './schemas';
import { authorizeSourceAction } from './source-access';
import type { WebActionServices } from './types';

const connectionProjection = { schema: connectionGetToolOutputSchema, project: projectConnectionGetForTools };
const agentProjections: Partial<Record<ActionId, ActionProjectionDefinition<unknown>>> = {
    'connection.create': connectionProjection,
    'connection.update': connectionProjection,
    'connection.duplicate': connectionProjection,
    // A human confirmation token must stay in the interactive proposal editor.
    'knowledge.previewProposal': {
        schema: z.object({
            expectedRevision: z.number().nullable(),
            duplicateId: z.string().nullable(),
            sql: z.string().nullable(),
            previousText: z.string().nullable(),
            candidates: z.array(z.unknown()),
        }),
    },
    'knowledge.listConnectors': {
        schema: z.object({
            connectors: z.array(
                z.object({
                    id: z.string(),
                    provider: z.string(),
                    status: z.string(),
                    knowledgeModelId: z.string(),
                    displayName: z.string().optional(),
                    repositoryFullName: z.string().optional(),
                    linearWorkspaceName: z.string().optional(),
                    lastSyncedAt: z.union([z.date(), z.string()]).nullable(),
                }),
            ),
        }),
    },
};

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
    'query.change',
    'query.studioRead',
    'query.studioChange',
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

    if (
        ['connection', 'tab', 'savedQuery', 'schema', 'table', 'resultSet', 'artifact', 'comparison', 'knowledge', 'catalog', 'work', 'report', 'migration'].includes(action.domain)
    ) {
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

    const agent = getAgentActionPolicy(definition);
    const allowedActors = (['user', 'agent', 'mcp', 'automation'] as const).filter(actor => (isAgentActor(actor) ? agent.mode === 'execute' : actors.includes(actor)));
    const projection = agentProjections[definition.id];
    return defineAction({
        ...definition,
        version: 1,
        outputSchema,
        handler: definition.domain === 'knowledge' ? (ctx, input) => definition.handler(scopeKnowledgeContext(ctx, definition.id), input) : definition.handler,
        permission: {
            organization: actionRequirements(definition.id, permissions ?? []),
            agent: agentPermissionChecks(action),
            resource: async (ctx, input) => {
                ctx = scopeKnowledgeContext(ctx, definition.id);
                await authorizeAgentResource(ctx, definition.id, input);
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
            actors: allowedActors,
            mcp,
            defaultProjection,
            projections: projection ? { ...projections, agent: projection, mcp: projection } : projections,
        },
        audit: audit ?? defaultActionAuditPolicy(definition.domain),
        desktopAuth: desktopAuth ?? getDefaultDesktopAuthMode(definition),
    });
}
