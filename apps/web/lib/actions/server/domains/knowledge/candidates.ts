import { ActionError, type ActionContext } from '@dory/actions';
import type { Candidate, CandidateDecision } from '@dory/shared/types/knowledge-candidate';
import { z } from 'zod';
import { safeExperienceText } from '@/lib/server/knowledge-memory/extract';
import { defineWebAction } from '../../define-web-action';
import { readWorkspace } from '../../policies';
import { authorizeSourceAction } from '../../source-access';
import type { WebActionServices } from '../../types';
import { objectId as id, objectTargetSchema as target } from './object-target';

type Context = ActionContext<WebActionServices>;
const output = z.custom<Candidate>();
const common = {
    domain: 'knowledge',
    permissions: readWorkspace,
    actors: ['user'],
    scopes: ['knowledge:read'],
    audit: { allowInputFields: [] },
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;

function unavailable(): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Experience unavailable.', { status: 403 });
}

function owner(ctx: Context) {
    if (!ctx.services.req || ctx.runtime === 'headless' || ctx.actor.type !== 'user' || ctx.actor.id !== ctx.userId || !ctx.access.isMember) unavailable();
    return { organizationId: ctx.organizationId, userId: ctx.userId };
}

// Authorize the persisted source, never a client-supplied replacement. Reuse the
// dictionary guard, including plugin snapshots and multi-connection model grants.
function authorize(ctx: Context) {
    const checks = new Map<string, Promise<boolean>>();
    return (candidate: Candidate, association?: string) => {
        if (candidate.kind === 'preference') return Promise.resolve(!association && candidate.scope === 'personal');
        const { connectionId, knowledgeModelId, sourceModelId } = candidate;
        if (!connectionId || !ctx.access.permissions.connection?.read || !ctx.access.permissions.data?.read) return Promise.resolve(false);
        const model = association ?? knowledgeModelId;
        const previous = candidate.scope === 'object' ? null : sourceModelId;
        const key = JSON.stringify([connectionId, model, previous]);
        const pending =
            checks.get(key) ??
            authorizeSourceAction(ctx, 'knowledge.readMemory', { connectionId, knowledgeModelId: model, previousKnowledgeModelId: previous }).then(
                () => true,
                () => false,
            );
        checks.set(key, pending);
        return pending;
    };
}

export async function requireCandidate(ctx: Context, id: string) {
    const candidate = await ctx.services.db.knowledge.candidates.get({ ...owner(ctx), id });
    if (!candidate || !(await authorize(ctx)(candidate))) unavailable();
    return candidate;
}

export const candidateActions = [
    defineWebAction({
        ...common,
        id: 'knowledge.getCandidateDecision',
        kind: 'query',
        risk: 'read',
        inputSchema: z.strictObject({ workId: id, analysisId: id, knowledgeModelId: id.nullable() }),
        outputSchema: z.custom<CandidateDecision>().nullable(),
        handler: async (ctx, input) => {
            const decision = await ctx.services.db.knowledge.candidates.decision({ ...owner(ctx), ...input });
            return decision && (await authorize(ctx)(decision.candidate)) ? decision : null;
        },
    }),
    defineWebAction({
        ...common,
        id: 'knowledge.listCandidates',
        kind: 'query',
        risk: 'read',
        inputSchema: z
            .strictObject({
                sourceKeys: z.array(z.string().min(1).max(600)).min(1).max(100).optional(),
                connectionId: id.optional(),
                target: target.optional(),
                preferences: z.boolean().optional(),
                knowledgeModelId: id.nullish(),
            })
            .refine(input => !!(input.sourceKeys || input.target || input.connectionId || input.preferences)),
        outputSchema: z.array(output),
        handler: async (ctx, input) => {
            const connectionId = input.target?.connectionId ?? input.connectionId;
            if (input.connectionId && input.connectionId !== connectionId) unavailable();
            const rows = await ctx.services.db.knowledge.candidates.list({ ...owner(ctx), ...input, connectionId });
            const allowed = authorize(ctx);
            const checks = await Promise.all(rows.map(row => allowed(row)));
            return rows.filter((_, i) => checks[i]);
        },
    }),
    defineWebAction({
        ...common,
        id: 'knowledge.updateCandidate',
        kind: 'command',
        risk: 'write',
        requiresConfirmation: false,
        inputSchema: z.discriminatedUnion('action', [
            z.strictObject({ id, expectedRevision: z.int().positive(), action: z.literal('edit'), text: z.string().trim().min(1).max(2000).refine(safeExperienceText) }),
            z.strictObject({ id, expectedRevision: z.int().positive(), action: z.literal('associate'), knowledgeModelId: id }),
            z.strictObject({ id, expectedRevision: z.int().positive(), action: z.enum(['ignore', 'apply', 'remove']) }),
        ]),
        outputSchema: output,
        handler: async (ctx, input) => {
            const candidate = await requireCandidate(ctx, input.id);
            if (input.action === 'associate' && (candidate.scope !== 'unassigned' || !(await authorize(ctx)(candidate, input.knowledgeModelId)))) unavailable();
            if ((input.action === 'apply' || input.action === 'remove') && candidate.kind !== 'preference') unavailable();
            return ctx.services.db.knowledge.candidates.update({ ...owner(ctx), ...input });
        },
    }),
];
