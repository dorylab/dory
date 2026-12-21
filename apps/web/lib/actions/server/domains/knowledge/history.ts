import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';

import { defineWebAction } from '../../define-web-action';
import { readKnowledge, writeKnowledge, readConnection } from '../../policies';
import { knowledgeVersionSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { snapshotQueryContextSchema } from './shared';

const document = z.object({ knowledgeModelId: z.string().min(1), sourceId: z.string().min(1) });
const revision = z.number().int().positive();
const version = document.extend({ revision });
const summary = version.extend({
    fileName: z.string(),
    connectionId: z.string().nullable(),
    connectionName: z.string().nullable(),
    createdAt: z.union([z.date(), z.string()]),
    createdBy: z.string().nullable(),
    origin: z.enum(['baseline', 'created', 'manual', 'generated', 'proposal', 'renamed', 'restore']),
    reason: z.string().nullable(),
    restoredFrom: revision.nullable(),
});
const detail = summary.extend({
    contentText: z.string(),
    sqlExample: snapshotQueryContextSchema
        .partial()
        .extend({
            sql: z.string(),
            connectionId: z.string(),
            database: z.string().nullish(),
            dialect: z.string().nullish(),
        })
        .nullable(),
});

type Context = ActionContext<WebActionServices>;
const unavailable = () => new DatabaseError('Knowledge version unavailable.', 404);

async function scope(ctx: Context, input: z.infer<typeof document>) {
    const { organizationId } = ctx;
    const { knowledgeModelId, sourceId } = input;
    const links = await knowledgeVersionSources(ctx, knowledgeModelId);
    const source = await ctx.services.db.knowledge.getKnowledgeSource({ organizationId, knowledgeModelId, id: sourceId });
    if (!source.currentRevision || source.connectorId || source.format !== 'markdown' || (source.connectionId && !links.has(source.connectionId))) throw unavailable();
    return { links, current: source.currentRevision };
}

async function read(ctx: Context, input: z.infer<typeof version>) {
    const { links } = await scope(ctx, input);
    const row = await ctx.services.db.knowledge.writeback.getVersion({ ...input, organizationId: ctx.organizationId });
    if ((row.connectionId && !links.has(row.connectionId)) || (row.sqlExample && (!links.has(row.sqlExample.connectionId) || row.sqlExample.connectionId !== row.connectionId)))
        throw unavailable();
    return { ...row, connectionName: row.connectionId ? (links.get(row.connectionId) ?? null) : null };
}

export const knowledgeHistoryActions = [
    defineWebAction({
        id: 'knowledge.listVersions',
        domain: 'knowledge',
        kind: 'query',
        risk: 'read',
        actors: ['user'],
        permissions: [...readKnowledge, ...readConnection],
        scopes: ['knowledge:read'],
        inputSchema: document,
        outputSchema: z.object({ current: revision, canRestore: z.boolean(), versions: z.array(summary.extend({ hasSql: z.boolean() })) }),
        handler: async (ctx, input) => {
            const { links, current } = await scope(ctx, input);
            const rows = await ctx.services.db.knowledge.writeback.listVersions({ ...input, organizationId: ctx.organizationId });
            return {
                current,
                canRestore: Boolean(ctx.access.permissions.knowledge?.write),
                versions: rows
                    .filter(row => !row.connectionId || links.has(row.connectionId))
                    .map(row => ({ ...row, connectionName: row.connectionId ? (links.get(row.connectionId) ?? null) : null })),
            };
        },
    }),
    defineWebAction({
        id: 'knowledge.getVersion',
        domain: 'knowledge',
        kind: 'query',
        risk: 'read',
        actors: ['user'],
        permissions: [...readKnowledge, ...readConnection],
        scopes: ['knowledge:read'],
        inputSchema: version,
        outputSchema: detail,
        handler: read,
    }),
    defineWebAction({
        id: 'knowledge.restoreVersion',
        domain: 'knowledge',
        kind: 'command',
        risk: 'write',
        actors: ['user'],
        permissions: [...readKnowledge, ...readConnection, ...writeKnowledge],
        scopes: ['knowledge:write'],
        requiresConfirmation: false,
        inputSchema: version.extend({ expectedRevision: revision, requestId: z.string().trim().min(1).max(128) }),
        outputSchema: version,
        handler: async (ctx, input) => {
            await read(ctx, input);
            const row = await ctx.services.db.knowledge.writeback.restoreVersion({ ...input, userId: ctx.userId, organizationId: ctx.organizationId });
            return { sourceId: row.sourceId, revision: row.revision, knowledgeModelId: row.knowledgeModelId };
        },
    }),
];
