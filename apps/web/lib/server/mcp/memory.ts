import { hasActionScope, type ActionContext } from '@dory/actions';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { isPluginConnection } from '@getdory/app-protocol';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { allowedSources } from '@/lib/actions/server/source-access';
import type { WebActionServices } from '@/lib/actions/server/types';
import { knowledgeTarget } from '@/lib/knowledge-target';
import { readMemoryContext, type ContextDocument } from '../knowledge-memory/context';
import { MCP_PERSONAL_MEMORY_SCOPE } from './auth';

const identifier = z
    .string()
    .min(1)
    .max(512)
    .refine(value => !!value.trim() && !value.includes('\0'));
const target = z
    .strictObject({
        database: identifier,
        catalog: identifier.optional(),
        schema: identifier.optional(),
        table: identifier.optional(),
        objectType: z.enum(['database', 'schema', 'table', 'view']).optional(),
    })
    .refine(
        value =>
            !value.objectType || (value.objectType === 'schema' ? !!value.schema && !value.table : value.objectType === 'database' ? !value.schema && !value.table : !!value.table),
    );

export const memoryReadInput = z.strictObject({
    connectionId: z.string().trim().min(1).max(512),
    target: target.optional(),
    workId: z.string().trim().min(1).optional(),
    cursor: z
        .string()
        .regex(/^[a-f0-9]{64}\.\d{1,15}$/)
        .optional(),
    maxChars: z.number().int().min(2).max(20_000).optional(),
});

export const memoryReadOutput = z.object({
    connectionId: z.string(),
    visibleScopes: z.array(z.enum(['personal', 'team'])),
    documents: z.array(
        z.object({
            scope: z.enum(['personal', 'team']),
            object: z
                .object({
                    kind: z.enum(['documentation', 'team', 'personal']),
                    modelName: z.string().nullable(),
                    target: z.object({
                        connectionId: z.string(),
                        database: z.string(),
                        catalog: z.string().nullish(),
                        schema: z.string().nullable(),
                        table: z.string().nullable(),
                        objectType: z.enum(['connection', 'database', 'schema', 'table', 'view']).optional(),
                    }),
                })
                .optional(),
            knowledgeModelId: z.string().nullable(),
            revision: z.number().int().positive(),
            markdown: z.string(),
            offset: z.number().int().nonnegative(),
            totalChars: z.number().int().nonnegative(),
        }),
    ),
    nextCursor: z.string().nullable(),
    untrustedContent: z.literal(true),
});

function unavailable(): never {
    throw Object.assign(new Error('Memory is unavailable for this connection.'), { code: 'FORBIDDEN', status: 403 });
}

// Bind a continuation to the current reader, connection, documents and revisions.
// Every page is re-authorized. No document ID, user ID or content travels in the cursor.
function paginate(documents: ContextDocument[], input: z.infer<typeof memoryReadInput>, identity: string[]) {
    const ordered = documents.filter(doc => doc.contentText.length).sort((a, b) => (a.knowledgeModelId ?? '').localeCompare(b.knowledgeModelId ?? ''));
    const version = createHash('sha256')
        .update(JSON.stringify([identity, input.connectionId, input.workId, input.target, ordered.map(doc => [doc.id, doc.revision])]))
        .digest('hex');
    const [expected, position] = input.cursor?.split('.') ?? [];
    const offset = Number(position ?? 0);
    const total = ordered.reduce((sum, doc) => sum + doc.contentText.length, 0);
    if (input.cursor && (expected !== version || offset >= total)) {
        throw Object.assign(new Error('Memory changed. Read again without a cursor.'), { code: 'STALE_CURSOR', status: 409 });
    }
    const page: z.infer<typeof memoryReadOutput>['documents'] = [];
    let remaining = input.maxChars ?? 10_000;
    let skipped = offset;
    let next = offset;
    for (const doc of ordered) {
        if (skipped >= doc.contentText.length) {
            skipped -= doc.contentText.length;
            continue;
        }
        let end = Math.min(skipped + remaining, doc.contentText.length);
        if (end < doc.contentText.length && /[\uD800-\uDBFF]/.test(doc.contentText[end - 1]!)) end--;
        if (end === skipped) break;
        const markdown = doc.contentText.slice(skipped, end);
        page.push({
            scope: doc.knowledgeModelId || doc.object?.kind === 'team' ? 'team' : 'personal',
            ...(doc.object && { object: doc.object }),
            knowledgeModelId: doc.knowledgeModelId,
            revision: doc.revision,
            markdown,
            offset: skipped,
            totalChars: doc.contentText.length,
        });
        next += markdown.length;
        remaining -= markdown.length;
        if (end < doc.contentText.length || !remaining || page.length >= 25) break;
        skipped = 0;
    }
    return { documents: page, nextCursor: next < total ? version + '.' + next : null };
}

export async function readMcpMemory(ctx: ActionContext<WebActionServices>, input: z.infer<typeof memoryReadInput>) {
    const { actor, access, organizationId, userId, services } = ctx;
    const { permissions } = access;
    const selection = services.knowledgeAccess;
    const { connectionId } = input;
    const allowed = allowedSources(ctx);
    if (
        actor.type !== 'mcp' ||
        services.agentTurn ||
        !access.isMember ||
        !permissions.connection?.read ||
        !permissions.data?.read ||
        !hasActionScope(actor.scopes, 'connections:read', { 'connections:read': ['read'] }) ||
        (services.analysisScope && !services.analysisScope.connectionIds.includes(connectionId)) ||
        (allowed && !allowed.includes(connectionId)) ||
        selection?.disabled ||
        (selection?.connectionIds && !selection.connectionIds.includes(connectionId))
    )
        unavailable();

    // External clients have no live snapshot session proof for private plugin notes.
    const includePersonal =
        !isPluginConnection(connectionId) && actor.metadata?.principalType === 'user' && actor.metadata.principalId === userId && actor.scopes.includes(MCP_PERSONAL_MEMORY_SCOPE);
    const granted = selection?.authorizedSourceIds;
    const teamSources = granted ? granted.filter(id => !allowed || allowed.includes(id)) : allowed;
    const includeTeam =
        (!teamSources || teamSources.includes(connectionId)) &&
        Boolean(permissions.knowledge?.read) &&
        hasActionScope(actor.scopes, 'knowledge:read', { 'knowledge:read': ['read'] }) &&
        hasActionScope(actor.scopes, 'assets:read', { 'assets:read': ['read', 'query:read'] });
    if (!includePersonal && !includeTeam) unavailable();
    const visibleScopes: z.infer<typeof memoryReadOutput>['visibleScopes'] = [];
    if (includePersonal) visibleScopes.push('personal');
    if (includeTeam) visibleScopes.push('team');
    const targets = [];
    if (input.target) {
        if (!isAnalysisDatabaseAllowed(services.analysisScope, connectionId, input.target.database) || isPluginConnection(connectionId)) unavailable();
        const source = await services.db.connections.getById(organizationId, connectionId);
        if (!source?.connection?.type) unavailable();
        const ref = input.target;
        targets.push(
            knowledgeTarget(
                {
                    ...ref,
                    connectionId,
                    objectType: ref.objectType ?? (ref.table ? 'table' : ref.schema ? 'schema' : 'database'),
                },
                source.connection.type,
            ),
        );
    }
    const documents = await readMemoryContext(services.db, {
        organizationId,
        userId,
        connectionId,
        includePersonal,
        includeTeam,
        explicitConnectionRead: !input.workId && !selection && !input.target,
        targets,
        allowedConnectionIds: includeTeam ? teamSources : allowed,
        modelIds: selection?.modelIds ?? (selection?.modelId ? [selection.modelId] : undefined),
    }).catch(unavailable);
    return { connectionId, visibleScopes, ...paginate(documents, input, [organizationId, userId]), untrustedContent: true as const };
}
