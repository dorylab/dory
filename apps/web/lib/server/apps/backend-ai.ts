import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DBService } from '@dory/database';
import { aiAuthorizeSchema, aiEmbedSchema, aiModelsSchema, aiRerankSchema, type AiAuthorization, type AiRerank, type Manifest } from '@getdory/app-protocol';

import { embedQuery, listRetrievalModels, rerankDocuments } from '../ai/retrieval';

type Context = {
    db: DBService;
    manifest: Manifest;
    userId: string;
    organizationId: string;
    connectionId: string;
    signal: AbortSignal;
    canExport: boolean;
    check: () => Promise<void>;
};

function scope({ manifest, userId, organizationId, connectionId }: Context) {
    return { appId: manifest.id, userId, organizationId, connectionId };
}

function requireAccess(ok: unknown, code = 'FORBIDDEN'): asserts ok {
    if (!ok) throw Error(code);
}

function permission(input: AiAuthorization) {
    return input.purpose === 'embedding' ? 'ai.embed' : 'ai.rerank';
}

// A grant authorizes repeated searches with new text against the same projection.
// Snapshots and row IDs change from one run to the next and are validated on read.
export function aiPolicy(manifest: Manifest, input: AiAuthorization) {
    return createHash('sha256')
        .update(
            JSON.stringify([
                manifest.publisher,
                manifest.id,
                manifest.type,
                manifest.version,
                manifest.backend?.methods,
                manifest.type === 'datasource' ? manifest.driver : manifest.permissions,
                input.table,
                input.purpose,
                input.modelId,
                input.revision,
                input.purpose === 'embedding' ? input.column : [...input.fields].sort(),
            ]),
        )
        .digest('hex');
}

const management = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('ai.revoke') }),
    z.strictObject({ action: z.enum(['ai.status', 'ai.approve']), request: aiAuthorizeSchema }),
]);

export async function manageAi(ctx: Context, raw: unknown) {
    const input = management.parse(raw);
    const store = ctx.db.apps.backend;
    const principal = scope(ctx);
    await ctx.check();
    if (input.action === 'ai.revoke') {
        await store.revokeAi(principal);
        return true;
    }
    const request = input.request;
    requireAccess(request.purpose !== 'rerank' || ctx.canExport);
    const declared = Object.values(ctx.manifest.backend?.methods ?? {});
    requireAccess(declared.some(m => m.permissions.includes(permission(request)) && m.permissions.includes('data.export')));
    const model = (await listRetrievalModels(ctx.db, ctx.organizationId)).find(m => m.id === request.modelId && m.revision === request.revision && m.purpose === request.purpose);
    requireAccess(model, 'AI_MODEL_UNAVAILABLE');
    const policy = aiPolicy(ctx.manifest, request);
    const count = request.purpose === 'embedding' ? 0 : request.candidateK;
    await ctx.check();
    if (input.action === 'ai.approve') await store.approveAi(principal, policy, count);
    const grant = await store.aiGrant(principal, policy);
    return { approved: !!grant && grant.maxCandidates >= count, provider: model.provider, model: model.model };
}

export async function callAi(ctx: Context, procedure: string, requestId: string, method: string, args: unknown[], project: (input: AiRerank) => Promise<string[]>) {
    await ctx.check();
    const methods = ctx.manifest.backend?.methods;
    requireAccess(methods && Object.hasOwn(methods, procedure) && args.length === 1);
    const spec = methods[procedure];
    const { db, organizationId, signal } = ctx;
    if (method === 'ai.listModels') {
        requireAccess(spec.permissions.includes('ai.models.read'));
        aiModelsSchema.parse(args[0]);
        return (await listRetrievalModels(db, organizationId)).filter(m => m.purpose !== 'rerank' || ctx.canExport);
    }
    requireAccess(method === 'ai.embed' || method === 'ai.rerank');
    requireAccess(spec.permissions.includes(method) && spec.permissions.includes('data.export'));
    const rerank = method === 'ai.rerank' ? aiRerankSchema.parse(args[0]) : null;
    if (rerank) requireAccess(ctx.canExport && spec.driverMethods?.includes('readRerankFields'));
    const request: AiAuthorization = rerank
        ? {
              purpose: 'rerank',
              table: rerank.table,
              version: rerank.version,
              text: rerank.text,
              fields: rerank.fields,
              modelId: rerank.modelId,
              revision: rerank.revision,
              candidateK: rerank.rowIds.length,
          }
        : { purpose: 'embedding', ...aiEmbedSchema.parse(args[0]) };
    const { modelId, revision, text } = request;
    const policy = aiPolicy(ctx.manifest, request);
    const principal = scope(ctx);
    const store = db.apps.backend;
    let grantId: string | undefined;
    async function verify() {
        await ctx.check();
        const grant = await store.aiGrant(principal, policy);
        requireAccess(grant && (!grantId || grant.id === grantId) && (request.purpose === 'embedding' || grant.maxCandidates >= request.candidateK), 'AI_CONSENT_REQUIRED');
        grantId = grant.id;
        signal.throwIfAborted();
    }
    const start = Date.now();
    let bytes = Buffer.byteLength(text);
    let code = 'OK';
    try {
        await verify();
        const documents = rerank && (await project(rerank));
        if (documents && rerank) {
            requireAccess(documents.length === rerank.rowIds.length && documents.every(d => d.trim() && Buffer.byteLength(d) <= 4096), 'RERANK_TEXT_MISSING');
            const size = documents.reduce((n, d) => n + Buffer.byteLength(d), 0);
            requireAccess(size <= 512 * 1024, 'MESSAGE_TOO_LARGE');
            bytes += size;
            await verify();
        }
        const result = documents
            ? await rerankDocuments(db, organizationId, modelId, revision, text, documents, signal, verify)
            : await embedQuery(db, organizationId, modelId, revision, text, signal, verify);
        await verify();
        return result;
    } catch (error) {
        code = signal.aborted
            ? 'CANCELLED'
            : error instanceof Error && /^(?:AI_[A-Z_]+|INVALID_AI_RESPONSE|RERANK_TEXT_MISSING|MESSAGE_TOO_LARGE|FORBIDDEN|SESSION_CLOSED)$/.test(error.message)
              ? error.message
              : 'AI_SERVICE_UNAVAILABLE';
        throw Error(code);
    } finally {
        // Only retain an opaque native model reference and counters.
        await store.audit(principal, { requestId, method, target: /^[a-f0-9]{64}$/.test(modelId) ? modelId : null, durationMs: Date.now() - start, bytes, code });
    }
}
