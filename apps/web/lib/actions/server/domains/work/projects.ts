import { ActionError, type ActionContext } from '@dory/actions';
import type { WorkProjectDraft } from '@dory/shared/types/work-project';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import { resolveProjectSelection } from '@dory/shared/utils/work-project';
import { isPluginConnection } from '@getdory/app-protocol';
import { z } from 'zod';

import { resolveOrganizationAccess } from '@/lib/server/authz';
import { allowsKnowledge, resolveKnowledgeAccess, runKnowledgeScope } from '@/lib/server/knowledge-access';
import { projectDraft, validateProjectDatabases, workProjectFields } from '@/lib/server/work-projects';
import { listWorkSources } from '@/lib/server/work-sources';
import { defineWebAction } from '../../define-web-action';
import { actorAuditSource } from '../../operation-context';
import { writeWork } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';

type Context = ActionContext<WebActionServices>;
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const id = z.string().trim().min(1).max(512);
const revision = z.number().int().positive().describe('Current revision returned by work.project.get or work.project.list.');
const target = z.strictObject({ projectId: id, revision });
const project = workProjectFields.extend({ id, revision, createdAt: z.string(), updatedAt: z.string() });
const outputSchema = z.object({ project });
const createInput = workProjectFields
    .partial({ instructions: true, connectionIds: true, knowledgeModelIds: true, databasesByConnection: true })
    .strict()
    .describe('Create a personal Work project. Select at least one authorized data source or knowledge base. Database lists are keyed by selected connection ID.');
const updateInput = target
    .extend({
        patch: workProjectFields
            .partial()
            .strict()
            .refine(fields => Object.keys(fields).length > 0),
    })
    .describe('Edit a personal Work project by revision. Unspecified fields are preserved. Supplied lists replace the previous selection.');

function personal(ctx: Context) {
    if (ctx.actor.metadata?.principalType === 'service') throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Work projects require a personal account.');
}

// Never expose a project name or instructions unless all its resources are visible.
// Resolve both selections in batches. Knowledge can legitimately use a different
// source from the SQL picker and does not grant SQL access to that source.
async function visible<T extends WorkProjectDraft & { id?: string }>(ctx: Context, projects: T[]): Promise<T[]> {
    const { db, analysisScope: scope } = ctx.services;
    const { permissions } = ctx.access;
    const allowed = allowedSources(ctx);
    const knowledge = ctx.services.knowledgeAccess ?? resolveKnowledgeAccess(runKnowledgeScope(scope), allowed);
    const candidates = projects.filter(item => {
        if (scope?.projectId && item.id !== scope.projectId) return false;
        if (!permissions.connection?.read) return false;
        if (item.knowledgeModelIds.length && (!permissions.knowledge?.read || knowledge.disabled)) return false;
        return item.connectionIds.every(connectionId => {
            if (!permissions.data?.read || (allowed && !allowed.includes(connectionId)) || (scope && !scope.connectionIds.includes(connectionId))) return false;
            const databases = getAnalysisDatabases(scope, connectionId);
            const selected = Object.hasOwn(item.databasesByConnection, connectionId) ? item.databasesByConnection[connectionId] : undefined;
            return !databases || Boolean(selected?.length && selected.every(name => databases.includes(name)));
        });
    });
    const connectionIds = [...new Set(candidates.flatMap(item => item.connectionIds))];
    const nativeIds = connectionIds.filter(id => !isPluginConnection(id));
    const pluginIds = connectionIds.filter(isPluginConnection);
    const knowledgeModelIds = [...new Set(candidates.flatMap(item => item.knowledgeModelIds))];
    const [active, models, plugins] = await Promise.all([
        nativeIds.length ? db.connections.listActiveIds(ctx.organizationId, nativeIds) : [],
        knowledgeModelIds.length ? db.knowledge.listModels({ organizationId: ctx.organizationId, knowledgeModelIds, forAnalysis: true }) : [],
        pluginIds.length ? resolveOrganizationAccess(ctx.organizationId, ctx.userId).then(access => listWorkSources(db, access, pluginIds)) : [],
    ]);
    const sources = new Set([...active, ...plugins.map(item => item.id)]);
    const bases = new Set(
        models
            .filter(
                model =>
                    model.dataSources.length &&
                    allowsKnowledge(
                        knowledge,
                        model.id,
                        model.dataSources.map(source => source.connectionId),
                    ),
            )
            .map(model => model.id),
    );
    return candidates.filter(item => item.connectionIds.every(id => sources.has(id)) && item.knowledgeModelIds.every(id => bases.has(id)));
}

async function checkProject<T extends WorkProjectDraft & { id?: string }>(ctx: Context, item: T) {
    if (!(await visible(ctx, [item])).length) throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'The project or one of its resources is unavailable in this scope.');
    return item;
}

async function loadProject(ctx: Context, input: { projectId: string; revision?: number }) {
    const item = await checkProject(ctx, await ctx.services.db.workProjects.get({ ...owner(ctx), projectId: input.projectId }));
    if (input.revision !== undefined && input.revision !== item.revision)
        throw new ActionError('ACTION_INPUT_INVALID', 'Project changed. Reload it before editing.', { status: 409 });
    return item;
}

async function prepare(ctx: Context, input: z.infer<typeof createInput> | z.infer<typeof updateInput>) {
    const current = 'patch' in input ? await loadProject(ctx, input) : undefined;
    const patch = 'patch' in input ? input.patch : input;
    const retained = Object.entries(current?.databasesByConnection ?? {}).filter(([id]) => !patch.connectionIds || patch.connectionIds.includes(id));
    const draft = projectDraft.parse({
        connectionIds: [],
        knowledgeModelIds: [],
        ...current,
        ...patch,
        databasesByConnection: patch.databasesByConnection ?? Object.fromEntries(retained),
    });
    if (Object.keys(draft.databasesByConnection).some(id => !draft.connectionIds.includes(id))) {
        throw new ActionError('ACTION_INPUT_INVALID', 'Select the data source for each database.');
    }
    const selection = resolveProjectSelection(draft);
    await checkProject(ctx, { ...draft, id: current?.id });
    // A proposal must not open connections. Revalidate the selection and live
    // databases after approval, immediately before the revision-guarded write.
    if (!ctx.services.agentPreflight) {
        await validateProjectDatabases(
            { ...owner(ctx), auditSource: actorAuditSource(ctx, 'ai_schema_metadata'), actionRunId: ctx.actionRunId, requestId: ctx.requestId },
            selection,
        );
    }
    return draft;
}

const common = {
    domain: 'work',
    actors: ['agent', 'mcp'],
    scopes: ['analysis:run'],
    permissions: [{ resource: 'work', action: 'read' }],
    audit: { allowInputFields: ['projectId', 'revision'] },
    authorizeResource: personal,
} satisfies Pick<Parameters<typeof defineWebAction>[0], 'domain' | 'actors' | 'scopes' | 'permissions' | 'audit' | 'authorizeResource'>;
const write = {
    ...common,
    kind: 'command' as const,
    risk: 'write' as const,
    scopes: ['write'],
    permissions: [...common.permissions, ...writeWork],
    requiresConfirmation: true,
};

export const workProjectActions = [
    defineWebAction({
        ...common,
        id: 'work.project.list',
        kind: 'query',
        risk: 'read',
        inputSchema: z.strictObject({}).describe('List personal Work projects available in the current scope.'),
        outputSchema: z.object({ projects: z.array(project.pick({ id: true, name: true, revision: true, updatedAt: true })) }),
        handler: async ctx => ({ projects: await visible(ctx, await ctx.services.db.workProjects.list(owner(ctx))) }),
    }),
    defineWebAction({
        ...common,
        id: 'work.project.get',
        kind: 'query',
        risk: 'read',
        inputSchema: z.strictObject({ projectId: id }).describe('Read a personal Work project, its settings, selected resources and current revision.'),
        outputSchema,
        handler: async (ctx, input) => ({ project: await loadProject(ctx, input) }),
    }),
    defineWebAction({
        ...write,
        id: 'work.project.create',
        inputSchema: createInput,
        outputSchema,
        authorizeResource: async (ctx, input) => {
            personal(ctx);
            if (ctx.services.agentPreflight) await prepare(ctx, input);
        },
        handler: async (ctx, input) => ({ project: await ctx.services.db.workProjects.create({ ...owner(ctx), ...(await prepare(ctx, input)) }) }),
    }),
    defineWebAction({
        ...write,
        id: 'work.project.update',
        inputSchema: updateInput,
        outputSchema,
        authorizeResource: async (ctx, input) => {
            personal(ctx);
            if (ctx.services.agentPreflight) await prepare(ctx, input);
        },
        handler: async (ctx, input) => ({
            project: await ctx.services.db.workProjects.update({ ...owner(ctx), projectId: input.projectId, revision: input.revision, ...(await prepare(ctx, input)) }),
        }),
    }),
    defineWebAction({
        ...write,
        id: 'work.project.delete',
        risk: 'destructive',
        inputSchema: target.describe('Delete a personal Work project by revision. Attached conversations are ungrouped, not deleted.'),
        outputSchema: z.object({ deleted: id }),
        authorizeResource: async (ctx, input) => {
            personal(ctx);
            await loadProject(ctx, input);
        },
        handler: async (ctx, input) => {
            await ctx.services.db.workProjects.delete({ ...owner(ctx), ...input });
            return { deleted: input.projectId };
        },
    }),
];
