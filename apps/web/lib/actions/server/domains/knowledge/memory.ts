import { memoryFeatures } from '@/lib/server/knowledge-memory/features';
import { ActionError, type ActionContext } from '@dory/actions';
import { z } from 'zod';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData } from '../../policies';
import type { WebActionServices } from '../../types';
import { claimSuggestion } from '@/lib/server/knowledge-memory/suggestions';
import { repeatedCondition } from '@/lib/server/knowledge-memory/samples';
import { detectSqlCorrection, suggestSqlCorrection } from '@/lib/server/knowledge-memory/sql-correction';
import { readSqlDraftProof } from '@/lib/server/knowledge-memory/sql-draft';
import { allowedSources } from '../../source-access';
import { publishMemoryText } from '@dory/shared/types/knowledge-memory';
import { objectTargetSchema } from './object-target';

type Context = ActionContext<WebActionServices>;
const read = {
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    actors: ['user'],
    permissions: [...readConnection, ...readData],
    scopes: ['knowledge:read'],
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;
const write = { ...read, kind: 'command' as const, risk: 'write' as const, requiresConfirmation: false, scopes: ['knowledge:write'] };
const id = z.string().trim().min(1).max(512);
const revision = z.int().positive();
const personal = z.object({ connectionId: id });
const target = personal.extend({ knowledgeModelId: id.nullish() });
const base = { expectedRevision: revision.nullable(), requestId: id };
const document = z.object({ id, connectionId: id, knowledgeModelId: id.nullable(), revision, contentText: z.string() });
const content = z.string().trim().min(1).max(120000);
const key = z.string().regex(/^suggest:[a-f0-9]{64}$/);
const scope = (ctx: Context, input: z.infer<typeof target>) => ({
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    connectionId: input.connectionId,
    knowledgeModelId: input.knowledgeModelId,
});
function changed(): never {
    throw new ActionError('ACTION_INPUT_INVALID', 'Memory changed. Review the latest version.', { status: 409 });
}
export const memoryActions = [
    defineWebAction({
        ...read,
        id: 'knowledge.readMemory',
        inputSchema: target.extend({ revision: revision.optional() }),
        outputSchema: document.nullable(),
        handler: (ctx, input) => ctx.services.db.knowledge.memory.read({ ...scope(ctx, input), revision: input.revision }),
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.memoryVersions',
        inputSchema: target,
        outputSchema: z.array(z.object({ revision, createdBy: id, createdAt: z.union([z.date(), z.string()]), origin: id })),
        handler: (ctx, input) => ctx.services.db.knowledge.memory.versions(scope(ctx, input)),
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.saveMemory',
        inputSchema: personal.extend({ ...base, contentText: z.string().max(120000), origin: z.enum(['manual', 'learning', 'suggestion']) }),
        outputSchema: document,
        handler: (ctx, input) => ctx.services.db.knowledge.memory.save({ ...scope(ctx, input), ...input }),
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.restoreMemory',
        inputSchema: target.extend({ ...base, restoreRevision: revision }),
        outputSchema: document,
        handler: async (ctx, input) => {
            const store = ctx.services.db.knowledge.memory;
            const owner = scope(ctx, input);
            const prior = await store.read({ ...owner, revision: input.restoreRevision });
            if (!prior) changed();
            return store.save({ ...owner, ...input, contentText: prior.contentText, origin: 'restore' });
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.publishMemory',
        inputSchema: target.extend({ ...base, knowledgeModelId: id, personalRevision: revision, selection: content, replaceText: content.optional() }),
        outputSchema: document,
        handler: async (ctx, input) => {
            const store = ctx.services.db.knowledge.memory;
            const owner = scope(ctx, input);
            const [own, team] = await Promise.all([
                store.read({ ...owner, knowledgeModelId: null }),
                input.expectedRevision === null ? null : store.read({ ...owner, revision: input.expectedRevision }),
            ]);
            if (!own || own.revision !== input.personalRevision || !own.contentText.includes(input.selection)) changed();
            if ((team?.revision ?? null) !== input.expectedRevision) changed();
            const contentText = publishMemoryText(team?.contentText ?? '', input.selection, input.replaceText);
            if (!contentText || !content.safeParse(contentText).success) changed();
            return store.save({ ...owner, contentText, requestId: input.requestId, personalRevision: own.revision, expectedRevision: input.expectedRevision, origin: 'publish' });
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.suggestMemory',
        inputSchema: personal.extend({ sessionId: id, setIndex: z.int().nonnegative(), sqlDraftProof: z.string().max(100000).optional() }),
        audit: { allowInputFields: ['connectionId', 'sessionId', 'setIndex'] },
        outputSchema: z
            .object({
                key,
                candidateId: id.optional(),
                sourceKey: z.string().max(1024).optional(),
                text: content,
                connectionId: id,
                revision: revision.nullable(),
                target: objectTargetSchema.optional(),
                knowledgeModelId: id.nullish(),
                origin: z.enum(['sql', 'chat']).optional(),
            })
            .nullable(),
        handler: async (ctx, input) => {
            if (!memoryFeatures.sql || !ctx.access.permissions.sql.read) return null;
            const db = ctx.services.db,
                owner = scope(ctx, input);
            const to = new Date(),
                from = new Date(to.getTime() - 7 * 86400000);
            const store = db.knowledge.memory;
            const first = await store.history({ ...owner, sessionId: input.sessionId, setIndex: input.setIndex, from, to, limit: 1 });
            const current = first.rows[0];
            if (!current || current.sessionId !== input.sessionId || current.setIndex !== input.setIndex || current.createdAt.getTime() < to.getTime() - 5 * 60000) return null;
            const dialect = current.dialect ?? (await db.connections.getById(ctx.organizationId, input.connectionId))?.connection.type;
            if (!dialect) return null;
            if (input.sqlDraftProof) {
                const draft = await readSqlDraftProof(input.sqlDraftProof, owner, current);
                if (!draft) return null;
                const correction = await detectSqlCorrection(
                    { connectionId: owner.connectionId, database: current.database, schema: draft.schema, dialect },
                    draft.sql,
                    current.sql,
                );
                const allowed = ctx.access.permissions.knowledge?.read ? allowedSources(ctx) : [];
                if (!correction || !current.auditId) return null;
                return suggestSqlCorrection(db, owner, correction, ctx.locale, ctx.services.analysisScope, allowed, 'sql:' + current.auditId);
            }
            const { rows } = await store.history({ ...owner, from, to, limit: 120 });
            const condition = await repeatedCondition(rows, current, dialect);
            return condition ? claimSuggestion(db, owner, condition, 86400000) : null;
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.dismissMemory',
        inputSchema: personal.extend({ key }),
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            await ctx.services.db.knowledge.memory.suppress({ ...scope(ctx, input), key: input.key, expiresAt: new Date(Date.now() + 30 * 86400000) });
            return true;
        },
    }),
];
