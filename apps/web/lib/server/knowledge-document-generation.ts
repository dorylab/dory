import { isGuestModel } from '@/lib/ai/guest-model';
import type { DBService } from '@dory/database';
import type { DocumentDraft, DocumentGenerationInput, DocumentGenerationPhase, GeneratedDocument } from '@dory/shared/types/knowledge-document-draft';
import { encrypt } from '@dory/shared/utils/crypto';
import { translate } from '@dory/i18n/translate';
import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';

import { resolveAiLanguageModel } from '@/lib/ai/execution/resolver';
import { generateStructuredJson } from '@/lib/ai/structured-output';
import type { DoryToolOperationContext } from '@/lib/ai/tools/dory-tool-operations';
import { generateValidatedDocumentDraft } from './knowledge-document-outline';
import { openKnowledgeCatalog, assertSchemaIdentity } from './knowledge-metadata';
import { outlineSchema, type TableFacts } from './knowledge-document-draft';

// Keep the generated body and schema signed independently of the human-authored definition.
export function draftDigest(scope: { organizationId: string; userId: string }, modelId: string, connectionId: string, doc: GeneratedDocument) {
    return createHash('sha256')
        .update(
            JSON.stringify([
                'knowledge-document-draft',
                scope.organizationId,
                scope.userId,
                modelId,
                connectionId,
                doc.contentText,
                doc.evidence.database,
                doc.evidence.tables.map(t => [
                    t.name,
                    t.digest,
                    ...(t.schema ? [t.schema.access, t.schema.origin, t.schema.coverage, t.schema.columns.map(c => [c.name, c.type, c.nullable])] : []),
                ]),
                doc.evidence.references.map(r => [r.kind, r.id]),
            ]),
        )
        .digest('hex');
}
export async function generateDocumentDraft(
    ctx: { db: DBService; organizationId: string; userId: string; req?: NextRequest; signal?: AbortSignal; actionRunId?: string | null; requestId?: string | null },
    input: DocumentGenerationInput,
    progress: (value: { phase: DocumentGenerationPhase; completedTables?: number }) => Promise<void> = async () => {},
): Promise<DocumentDraft> {
    const repo = ctx.db.knowledge;
    const { source, references } = await repo.documentGenerationContext({ ...input, organizationId: ctx.organizationId });
    const op: DoryToolOperationContext = {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        currentConnectionId: input.connectionId,
        locale: input.locale,
        auditSource: 'dory_schema_metadata',
        actionRunId: ctx.actionRunId ?? null,
        requestId: ctx.requestId ?? null,
    };
    const scope = { organizationId: ctx.organizationId, userId: ctx.userId, knowledgeModelId: input.knowledgeModelId, connectionId: input.connectionId };
    const catalog = await openKnowledgeCatalog(ctx.db, scope, { write: false, signal: ctx.signal, op });
    const entries = await catalog.tables(input.database);
    const names = [...new Set(input.tables)];
    const facts: TableFacts[] = [],
        failedTables: string[] = [];
    for (let offset = 0; offset < names.length; offset += 4) {
        const chunk = names.slice(offset, offset + 4);
        const result = await Promise.allSettled(chunk.map(name => entries.describe(name)));
        result.forEach((r, i) => {
            if (r.status === 'fulfilled') facts.push(r.value);
            else failedTables.push(chunk[i]);
        });
        await progress({ phase: 'reading', completedTables: Math.min(offset + chunk.length, names.length) });
    }
    if (failedTables.length) return { topics: [], failedTables };
    await progress({ phase: 'organizing' });
    await entries.constraints?.(facts);
    await assertSchemaIdentity(ctx.db, scope, facts, false, ctx.signal);
    const ai = await resolveAiLanguageModel({ role: 'action', organizationId: ctx.organizationId, req: ctx.req, db: ctx.db });
    const deadline = AbortSignal.timeout(180_000);
    const abortSignal = AbortSignal.any([deadline, ...(ctx.signal ? [ctx.signal] : []), ...(ctx.req ? [ctx.req.signal] : [])]);
    const topics = await generateValidatedDocumentDraft({
        allowCorrection: !isGuestModel(ai.model),
        source: { name: source.name, database: input.database },
        locale: input.locale,
        goal: input.prompt,
        tables: facts,
        references,
        label: key => translate(input.locale, 'Knowledge.Generation.' + key),
        progress: phase => progress({ phase }),
        generate: async request => ({
            text: JSON.stringify(
                await generateStructuredJson({
                    ...request,
                    model: ai.model,
                    schema: outlineSchema,
                    strictText: true,
                    abortSignal,
                    timeoutMs: 180_000,
                    temperature: 0.2,
                    context: {
                        organizationId: ctx.organizationId,
                        userId: ctx.userId,
                        feature: 'knowledge_document_generation',
                        promptVersion: 2,
                        model: ai.modelName,
                        provider: ai.providerKey,
                        gateway: ai.gateway,
                    },
                }),
            ),
        }),
    });
    await assertSchemaIdentity(ctx.db, scope, facts, false, ctx.signal);
    const signedTopics = await Promise.all(
        topics.map(async topic => ({
            ...topic,
            documents: await Promise.all(topic.documents.map(async doc => ({ ...doc, proof: await encrypt(draftDigest(ctx, input.knowledgeModelId, input.connectionId, doc)) }))),
        })),
    );
    return { topics: signedTopics, failedTables: [] };
}
