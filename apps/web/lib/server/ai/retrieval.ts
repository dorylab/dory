import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';

import { addressScope, serviceJson } from '@dory/app-host/backend-http';
import type { DBService } from '@dory/database';
import type { OrganizationAiProviderPublic, OrganizationAiProviderType } from '@dory/database/postgres/impl/organization-ai-providers';
import type { RetrievalProviderModel } from '@dory/database/postgres/schemas/organization-ai-providers';
import { getOrganizationAiProviderEntitlementModeForServer, resolveOrganizationAiProviderCapabilityForOrganization } from '@dory/ee/ai/organization-ai-providers';
import { AI_PROVIDER_OPTIONS, getDefaultAiProviderBaseUrl, isAiProviderApiKeyRequired, retrievalProtocols } from '@dory/ee/ai/provider-options';
import { isBillingEnabledForServer } from '@dory/shared/runtime';
import type { RetrievalModel } from '@getdory/app-protocol';

export type { RetrievalModel };

export const retrievalConfigSchema = z
    .strictObject({
        purpose: z.enum(['embedding', 'rerank']),
        protocol: z.enum(['openai', 'cohere', 'jina']),
        model: z
            .string()
            .trim()
            .min(1)
            .max(160)
            .regex(/^[^\u0000-\u001f\u007f]+$/),
        dimensions: z.int().min(1).max(65536).nullable().default(null),
        enabled: z.boolean(),
        isDefault: z.boolean(),
    })
    .refine(
        value => (!value.isDefault || value.enabled) && (value.purpose === 'embedding' ? value.protocol === 'openai' : value.protocol !== 'openai' && value.dimensions === null),
    );
export const retrievalConfigsSchema = z
    .array(retrievalConfigSchema)
    .max(24)
    .refine(models => {
        const defaults = models.filter(model => model.isDefault);
        return new Set(models.map(model => model.purpose + '/' + model.model)).size === models.length && new Set(defaults.map(model => model.purpose)).size === defaults.length;
    });

type Credentials = { provider: OrganizationAiProviderType; baseUrl?: string | null; apiKey?: string | null };
type Purpose = RetrievalProviderModel['purpose'];
type Score = { index: number; score: number };
type VerifyAccess = () => Promise<void>;
const invalid = () => Error('INVALID_AI_RESPONSE');

// The API host comes only from the native provider. Guests supply no URLs or headers.
// Allow a local, explicitly configured dev server on Desktop and self-hosted Dory.
function endpoint(provider: OrganizationAiProviderType, baseUrl: string | null | undefined, purpose: Purpose) {
    const base = baseUrl || getDefaultAiProviderBaseUrl(provider);
    const url = new URL(base);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const local = ['localhost', '127.0.0.1', '::1'].includes(hostname);
    const privateIp = !local && isIP(hostname) !== 0 && addressScope(hostname) === 'private';
    if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.port === '0' ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && (local || privateIp))) ||
        ((local || privateIp) && isBillingEnabledForServer())
    )
        throw Error('INVALID_AI_ENDPOINT');
    url.pathname = url.pathname.replace(/\/+$/, '') + (purpose === 'embedding' ? '/embeddings' : '/rerank');
    return { url, local, privateIp, hostname };
}

export function validRetrievalModels(config: Pick<Credentials, 'provider' | 'baseUrl'>, models?: RetrievalProviderModel[]) {
    return (models ?? []).every(model => {
        if (!retrievalProtocols(config.provider).includes(model.protocol)) return false;
        try {
            endpoint(config.provider, config.baseUrl, model.purpose);
            return true;
        } catch {
            return false;
        }
    });
}

function digest(...parts: unknown[]) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function publicModel(row: OrganizationAiProviderPublic, config: RetrievalProviderModel): RetrievalModel {
    const id = digest(row.organizationId, row.id, config.purpose, config.model);
    const target = endpoint(row.provider, row.baseUrl, config.purpose);
    const provider = AI_PROVIDER_OPTIONS.find(option => option.value === row.provider)?.label ?? row.provider;
    return {
        id,
        provider,
        name: config.model,
        model: config.model,
        purpose: config.purpose,
        isDefault: config.isDefault,
        ...(config.dimensions ? { dimensions: config.dimensions } : {}),
        revision: digest(id, row.provider, config.protocol, target.url.href, config.dimensions),
    };
}

async function catalog(db: DBService, organizationId: string) {
    const capability = await resolveOrganizationAiProviderCapabilityForOrganization(db, organizationId, getOrganizationAiProviderEntitlementModeForServer());
    if (!capability.enabled) return [];
    const rows = await db.organizationAiProviders.list(organizationId, true);
    return rows.flatMap(row => {
        if (!row.enabled || row.organizationId !== organizationId || (isAiProviderApiKeyRequired(row.provider) && !row.hasKey)) return [];
        return (row.retrievalModels ?? [])
            .filter(config => config.enabled && validRetrievalModels(row, [config]))
            .map(config => ({ configId: row.id, model: publicModel(row, config) }));
    });
}

export async function listRetrievalModels(db: DBService, organizationId: string): Promise<RetrievalModel[]> {
    const result = await catalog(db, organizationId);
    const models = result.map(entry => entry.model);
    for (const model of models) {
        if (models.some(other => other.id !== model.id && model.purpose === other.purpose && model.model === other.model && model.provider === other.provider)) {
            model.name += ' · ' + model.id.slice(-8);
        }
    }
    return models.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

async function resolve(db: DBService, organizationId: string, id: string, revision: string, purpose: Purpose) {
    const match = (await catalog(db, organizationId)).find(entry => entry.model.id === id && entry.model.purpose === purpose && entry.model.revision === revision);
    if (!match) throw Error('AI_MODEL_UNAVAILABLE');
    // Resolve the selected credential only. The joined read protects against a
    // grant for an old configuration being applied to a new endpoint.
    const selected = await db.organizationAiProviders.resolveRetrieval(organizationId, match.configId, purpose, match.model.model);
    if (!selected || !validRetrievalModels(selected.provider, [selected.retrieval]) || publicModel(selected.provider, selected.retrieval).revision !== revision)
        throw Error('AI_MODEL_UNAVAILABLE');
    return selected;
}

async function request(credentials: Credentials, purpose: Purpose, body: object, signal: AbortSignal, verify?: VerifyAccess): Promise<unknown> {
    signal.throwIfAborted();
    const { url, local, privateIp, hostname } = endpoint(credentials.provider, credentials.baseUrl, purpose);
    const secret = credentials.apiKey || undefined;
    if (!secret && isAiProviderApiKeyRequired(credentials.provider)) throw Error('AI_MODEL_UNAVAILABLE');
    const bytes = JSON.stringify(body);
    if (Buffer.byteLength(bytes) > 1024 * 1024) throw Error('MESSAGE_TOO_LARGE');
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    let revoked = false;
    const check = async () => {
        timeout.throwIfAborted();
        try {
            await verify?.();
        } catch {
            revoked = true;
            throw Error('AI_CONSENT_REQUIRED');
        }
        timeout.throwIfAborted();
    };
    try {
        if (url.protocol === 'https:' && !local) {
            return await serviceJson({
                origin: url.origin,
                privateAddresses: privateIp ? [hostname] : [],
                operation: { method: 'POST', path: url.pathname },
                body,
                secret,
                signal: timeout,
                check,
            });
        }
        await check();
        const response = await fetch(url, {
            method: 'POST',
            redirect: 'error',
            cache: 'no-store',
            signal: timeout,
            headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: 'Bearer ' + secret } : {}) },
            body: bytes,
        });
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw invalid();
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        for (;;) {
            const part = await reader.read();
            if (part.done) break;
            length += part.value.length;
            if (length > 4 * 1024 * 1024) {
                await reader.cancel();
                throw invalid();
            }
            chunks.push(part.value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        signal.throwIfAborted();
        if (revoked) throw Error('AI_CONSENT_REQUIRED');
        throw Error(timeout.aborted ? 'AI_TIMEOUT' : 'AI_SERVICE_UNAVAILABLE');
    }
}

async function embed(credentials: Credentials, config: RetrievalProviderModel, text: string, signal: AbortSignal, verify?: VerifyAccess) {
    if (!text.trim() || text.length > 8192) throw Error('INVALID_REQUEST');
    const data = await request(
        credentials,
        config.purpose,
        {
            model: config.model,
            input: text,
            encoding_format: 'float',
            ...(config.dimensions ? { dimensions: config.dimensions } : {}),
        },
        signal,
        verify,
    );
    const result = z.object({ data: z.tuple([z.object({ embedding: z.array(z.number()).min(1).max(65536) })]) }).safeParse(data);
    if (!result.success) throw invalid();
    const vector = result.data.data[0].embedding;
    if (config.dimensions && config.dimensions !== vector.length) throw Error('AI_DIMENSION_MISMATCH');
    if (!vector.every(value => Number.isFinite(Math.fround(value)))) throw invalid();
    return vector;
}

async function rerank(credentials: Credentials, config: RetrievalProviderModel, query: string, documents: string[], signal: AbortSignal, verify?: VerifyAccess): Promise<Score[]> {
    if (!query.trim() || query.length > 8192 || !documents.length || documents.length > 200 || documents.some(doc => !doc.trim())) throw Error('INVALID_REQUEST');
    const data = await request(
        credentials,
        config.purpose,
        {
            model: config.model,
            query,
            documents,
            top_n: documents.length,
            ...(config.protocol === 'jina' ? { return_documents: false } : {}),
        },
        signal,
        verify,
    );
    const result = z
        .object({
            results: z
                .array(
                    z.object({
                        index: z
                            .int()
                            .min(0)
                            .max(documents.length - 1),
                        relevance_score: z.number(),
                    }),
                )
                .length(documents.length),
        })
        .safeParse(data);
    if (!result.success || new Set(result.data.results.map(row => row.index)).size !== documents.length) throw invalid();
    return result.data.results.map(row => ({ index: row.index, score: row.relevance_score })).sort((a, b) => b.score - a.score || a.index - b.index);
}

export async function embedQuery(
    db: DBService,
    organizationId: string,
    modelId: string,
    revision: string,
    text: string,
    signal: AbortSignal,
    verify?: VerifyAccess,
): Promise<number[]> {
    const selected = await resolve(db, organizationId, modelId, revision, 'embedding');
    return embed(selected.provider, selected.retrieval, text, signal, verify);
}

export async function rerankDocuments(
    db: DBService,
    organizationId: string,
    modelId: string,
    revision: string,
    query: string,
    documents: string[],
    signal: AbortSignal,
    verify?: VerifyAccess,
): Promise<Score[]> {
    const selected = await resolve(db, organizationId, modelId, revision, 'rerank');
    return rerank(selected.provider, selected.retrieval, query, documents, signal, verify);
}

export async function testRetrievalModel(credentials: Credentials, config: RetrievalProviderModel, signal: AbortSignal) {
    if (!validRetrievalModels(credentials, [config])) throw Error('INVALID_AI_ENDPOINT');
    const start = performance.now();
    const query = 'Red triangle';
    if (config.purpose === 'embedding') {
        const vector = await embed(credentials, config, query, signal);
        return { dimensions: vector.length, elapsedMs: Math.round(performance.now() - start) };
    }
    const documents = ['Blue square', 'Red triangle', 'Amber circle'];
    const scores = await rerank(credentials, config, query, documents, signal);
    return { ranking: scores.map(({ index, score }) => ({ document: documents[index], score })), elapsedMs: Math.round(performance.now() - start) };
}
