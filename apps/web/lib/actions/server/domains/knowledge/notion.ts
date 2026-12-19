import { z } from 'zod';

import { getKnowledgeConnectorSyncRunner } from '@/lib/server/knowledge-connector-sync';
import { listNotionPages, validateNotionPageIds } from '@/lib/server/notion-client';
import { assertNotionAdmin, notionConfigured, saveNotionToken, withNotionAccess } from '@/lib/server/notion-credentials';
import { defineWebAction } from '../../define-web-action';
import { writeKnowledge } from '../../policies';

const model = z.object({ knowledgeModelId: z.string().min(1) });
const credential = z.object({ id: z.string(), workspaceId: z.string(), workspaceName: z.string(), status: z.enum(['active', 'invalid']), version: z.number().int() });
const access = model.extend({ credentialId: z.string().min(1), credentialVersion: z.number().int().positive() });
const common = {
    domain: 'knowledge' as const,
    actors: ['user'] as ['user'],
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    audit: { allowInputFields: ['knowledgeModelId'] },
};
const query = { ...common, kind: 'query', risk: 'read' } as const;
const command = { ...common, kind: 'command', risk: 'write', requiresConfirmation: false } as const;

export function notionSelectionFields(connector: { notionCredentialId: string | null; notionPageIds: string[] }, canManage: boolean) {
    return {
        notionPageCount: connector.notionPageIds.length,
        notionCredentialId: canManage ? connector.notionCredentialId : undefined,
        notionPageIds: canManage ? connector.notionPageIds : undefined,
    };
}

export const notionKnowledgeActions = [
    defineWebAction({
        ...query,
        id: 'knowledge.getNotionConnectorSetup',
        inputSchema: model,
        outputSchema: z.object({ configured: z.boolean(), credentials: z.array(credential) }),
        handler: async (ctx, input) => {
            assertNotionAdmin(ctx);
            await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, ...input });
            const configured = notionConfigured();
            return { configured, credentials: configured ? await ctx.services.db.knowledge.notion.listCredentials(ctx.organizationId) : [] };
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.saveNotionToken',
        inputSchema: model.extend({
            token: z.string().trim().min(1).max(4096),
            replacement: z.object({ id: z.string().min(1), version: z.number().int().positive() }).optional(),
        }),
        outputSchema: credential,
        handler: async (ctx, input) => {
            assertNotionAdmin(ctx);
            await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId });
            const saved = await saveNotionToken(ctx.services.db, { ...input, organizationId: ctx.organizationId });
            if (input.replacement) getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
            return saved;
        },
    }),
    defineWebAction({
        ...query,
        id: 'knowledge.listNotionPages',
        inputSchema: access.extend({ after: z.string().max(1000).optional(), search: z.string().trim().max(160).optional() }),
        outputSchema: z.object({
            nodes: z.array(z.object({ id: z.string(), name: z.string(), url: z.string() })),
            pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        }),
        handler: async (ctx, input) => {
            assertNotionAdmin(ctx);
            await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId });
            return withNotionAccess(ctx.services.db, ctx.organizationId, input.credentialId, async (token, version) => {
                if (version !== input.credentialVersion) throw new Error('Notion credential unavailable.');
                return listNotionPages(token, input);
            });
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.saveNotionSelection',
        inputSchema: access.extend({
            pageIds: z.array(z.string().uuid().toLowerCase()).min(1).max(100),
            editing: z.object({ id: z.string().min(1), revision: z.number().int().nonnegative() }).optional(),
            sharingConfirmed: z.literal(true),
        }),
        outputSchema: z.object({ id: z.string() }),
        handler: async (ctx, input) => {
            assertNotionAdmin(ctx);
            const { organizationId, userId } = ctx;
            const { db } = ctx.services;
            await db.knowledge.getModel({ organizationId, knowledgeModelId: input.knowledgeModelId });
            const pageIds = [...new Set(input.pageIds)];
            await withNotionAccess(db, organizationId, input.credentialId, async (token, version) => {
                if (version !== input.credentialVersion) throw new Error('Notion credential unavailable.');
                await validateNotionPageIds(token, pageIds);
            });
            const saved = await db.knowledge.notion.saveSelection({ ...input, pageIds, organizationId, userId });
            getKnowledgeConnectorSyncRunner(db).wake(ctx.services.defer);
            return saved;
        },
    }),
];
