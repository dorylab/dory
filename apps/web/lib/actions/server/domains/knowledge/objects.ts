import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { objectKey, objectKind } from '@dory/shared/types/knowledge-object';
import { z } from 'zod';

import { denyKnowledgeSource, openKnowledgeCatalog } from '@/lib/server/knowledge-metadata';

import { defineWebAction } from '../../define-web-action';
import { readConnection, readData, readKnowledge, writeKnowledge } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { dictionaryTables, objectId as id, objectTargetSchema as target, validateObjectBatch } from './object-target';

type Context = ActionContext<WebActionServices>;
const lookup = z.object({ target, knowledgeModelId: id.nullable() });
const binding = lookup.extend({ knowledgeModelId: id });
const revision = z.int().positive();
const document = binding.extend({ sourceId: id, contentText: z.string(), revision });
const revise = binding.extend({ sourceId: id, expectedRevision: revision });
const origin = z.enum(['sql', 'chat', 'manual']);
const visibility = z.enum(['personal', 'team']).optional();
const text = z.string().trim().min(1).max(2000);
const memory = lookup.extend({ id, text, origin, revision, visibility, updatedAt: z.string().optional(), canEdit: z.boolean().optional() });
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const grants = (ctx: Context) => ({
    includeTeam: !!ctx.access.permissions.knowledge?.read,
    allowTeamWrite: !!(ctx.access.permissions.knowledge?.read && ctx.access.permissions.knowledge.write),
});
const read = {
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    actors: ['user'],
    permissions: [...readConnection, ...readData],
    scopes: ['knowledge:read'],
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;
const write = { ...read, kind: 'command' as const, risk: 'write' as const, requiresConfirmation: false, scopes: ['knowledge:write'] };
const sharedWrite = { ...write, permissions: [...read.permissions, ...readKnowledge, ...writeKnowledge] };
const catalog = (ctx: Context, knowledgeModelId: string, connectionId: string, write: boolean) =>
    openKnowledgeCatalog(ctx.services.db, { ...owner(ctx), knowledgeModelId, connectionId }, { access: { ...ctx.access, ...owner(ctx) }, signal: ctx.signal, write });

async function visibleModels(ctx: Context) {
    if (!ctx.services.req || ctx.runtime === 'headless' || ctx.actor.type !== 'user' || ctx.actor.id !== ctx.userId || !ctx.access.isMember) denyKnowledgeSource();
    const allowed = allowedSources(ctx);
    const models = await ctx.services.db.knowledge.listModels({ organizationId: ctx.organizationId, forAnalysis: true });
    return allowed ? models.filter(m => m.dataSources.length && m.dataSources.every(s => allowed.includes(s.connectionId))) : models;
}

const nullableValue = (value: unknown) => {
    if (value == null) return null;
    const name = String(value).toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(name)) return true;
    if (['false', '0', 'no', 'n'].includes(name)) return false;
    return null;
};
export const objectActions = [
    defineWebAction({
        ...read,
        id: 'knowledge.searchObjects',
        permissions: [...read.permissions, ...readKnowledge],
        inputSchema: z.object({ query: z.string().trim().min(1).max(160) }),
        outputSchema: z.object({ entries: z.array(binding.extend({ connectionName: z.string().optional() })) }),
        handler: async (ctx, input) => {
            const models = await visibleModels(ctx);
            const names = new Map(models.flatMap(m => m.dataSources.map(s => [s.connectionId, s.name] as const)));
            const rows = models.length
                ? await ctx.services.db.knowledge.objects.findBindings({ ...owner(ctx), knowledgeModelIds: models.map(m => m.id), query: input.query, limit: 50 })
                : [];
            const entries = rows.filter(row => models.some(m => m.id === row.knowledgeModelId && m.dataSources.some(s => s.connectionId === row.target.connectionId)));
            return { entries: entries.map(row => ({ ...row, connectionName: names.get(row.target.connectionId) })) };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.objectModels',
        permissions: [...read.permissions, ...readKnowledge],
        inputSchema: z.object({ target }),
        outputSchema: z.object({ models: z.array(z.object({ id, name: z.string(), linked: z.boolean(), connected: z.boolean() })) }),
        handler: async (ctx, { target }) => {
            const models = await visibleModels(ctx);
            const connected = models.filter(m => m.dataSources.some(s => s.connectionId === target.connectionId)).map(m => m.id);
            const links = connected.length ? await ctx.services.db.knowledge.objects.findBindings({ ...owner(ctx), knowledgeModelIds: connected, target }) : [];
            const ids = new Set(links.map(row => row.knowledgeModelId));
            return { models: models.map(({ id, name }) => ({ id, name, linked: ids.has(id), connected: connected.includes(id) })) };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.listObjects',
        inputSchema: z.object({ connectionId: id, knowledgeModelId: id.nullable() }),
        outputSchema: z.array(
            z.object({
                target,
                hasDocument: z.boolean(),
                memoryCount: z.int().nonnegative(),
                shared: z.boolean().optional(),
                personal: z.boolean().optional(),
                updatedAt: z.string().nullish(),
            }),
        ),
        handler: (ctx, input) => ctx.services.db.knowledge.objects.list({ ...owner(ctx), ...input, ...grants(ctx) }),
    }),
    defineWebAction({
        ...sharedWrite,
        id: 'knowledge.addObjects',
        inputSchema: z
            .object({ connectionId: id, knowledgeModelId: id, targets: z.array(target).min(1).max(100) })
            .refine(i => i.targets.every(t => t.connectionId === i.connectionId)),
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            const source = await catalog(ctx, input.knowledgeModelId, input.connectionId, true);
            await validateObjectBatch(source, input.connectionId, input.targets);
            await ctx.services.db.knowledge.objects.addObjects({ ...owner(ctx), ...input });
            return true;
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.removeObject',
        permissions: [...read.permissions, ...readKnowledge],
        inputSchema: binding.extend({ personal: z.boolean().optional() }),
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            if (!input.personal && !grants(ctx).allowTeamWrite) denyKnowledgeSource();
            await ctx.services.db.knowledge.objects.removeObject({ ...owner(ctx), ...input, connectionId: input.target.connectionId });
            return true;
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.readObject',
        inputSchema: lookup,
        outputSchema: z.object({ document: document.nullable(), previousDocument: document.nullish(), memories: z.array(memory) }),
        handler: (ctx, input) => ctx.services.db.knowledge.objects.read({ ...owner(ctx), ...input, ...grants(ctx) }),
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.describeObject',
        permissions: [...read.permissions, ...readKnowledge],
        scopes: ['knowledge:read', 'schema:read'],
        inputSchema: binding,
        outputSchema: z.object({
            comment: z.string().nullable(),
            columns: z.array(z.object({ columnName: z.string(), columnType: z.string(), comment: z.string().nullable(), nullable: z.boolean().nullable() })),
        }),
        handler: async (ctx, { target, knowledgeModelId }) => {
            const kind = objectKind(target);
            if (kind !== 'table' && kind !== 'view') return { comment: null, columns: [] };
            const source = await catalog(ctx, knowledgeModelId, target.connectionId, false);
            const { tables, rows } = await dictionaryTables(source, target.connectionId, target.database, kind);
            const match = rows.find(row => objectKey(row.target) === objectKey(target));
            if (!match) denyKnowledgeSource();
            const facts = await tables.describe(match.name);
            return {
                comment: facts.comment,
                columns: facts.columns.map(c => ({
                    columnName: c.columnName,
                    columnType: c.columnType ?? '',
                    comment: c.comment ?? null,
                    nullable: nullableValue(c.nullable ?? c.isNullable),
                })),
            };
        },
    }),
    defineWebAction({
        ...sharedWrite,
        id: 'knowledge.saveObjectDocument',
        inputSchema: binding.extend({
            contentText: z
                .string()
                .max(120000)
                .refine(v => !!v.trim()),
            expectedRevision: revision.nullable(),
        }),
        outputSchema: document,
        handler: async (ctx, input) => {
            if (input.expectedRevision === null) {
                const links = await ctx.services.db.knowledge.objects.findBindings({ ...owner(ctx), knowledgeModelIds: [input.knowledgeModelId], target: input.target });
                if (!links.length) denyKnowledgeSource();
            }
            return ctx.services.db.knowledge.objects.saveDocument({ ...owner(ctx), ...input });
        },
    }),
    defineWebAction({
        ...sharedWrite,
        id: 'knowledge.relinkObjectDocument',
        inputSchema: revise,
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            await ctx.services.db.knowledge.objects.relinkDocument({ ...owner(ctx), ...input, connectionId: input.target.connectionId });
            return true;
        },
    }),
    defineWebAction({
        ...sharedWrite,
        id: 'knowledge.deleteObjectDocument',
        inputSchema: revise,
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            await ctx.services.db.knowledge.objects.deleteDocument({ ...owner(ctx), ...input, connectionId: input.target.connectionId });
            return true;
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.saveObjectMemory',
        inputSchema: lookup
            .extend({ id: id.optional(), previousKnowledgeModelId: id.nullable().optional(), text, origin, requestId: id, expectedRevision: revision.nullable(), visibility })
            .refine(v =>
                v.id ? v.expectedRevision !== null && v.previousKnowledgeModelId !== undefined : v.expectedRevision === null && v.previousKnowledgeModelId === undefined,
            ),
        outputSchema: memory,
        handler: (ctx, input) => ctx.services.db.knowledge.objects.saveMemory({ ...owner(ctx), ...input, allowTeamWrite: grants(ctx).allowTeamWrite }),
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.deleteObjectMemory',
        inputSchema: lookup.extend({ id, expectedRevision: revision, visibility }),
        outputSchema: z.boolean(),
        handler: async (ctx, input) => {
            const removed = await ctx.services.db.knowledge.objects.deleteMemory({ ...owner(ctx), ...input, allowTeamWrite: grants(ctx).allowTeamWrite });
            if (!removed) throw new DatabaseError('Memory changed or unavailable.', 409);
            return true;
        },
    }),
];
