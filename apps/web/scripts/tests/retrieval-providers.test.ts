import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { PostgresAppsRepository } from '@dory/database/postgres/impl/apps';
import type { DBService } from '@dory/database';
import type { RetrievalProviderModel } from '@dory/database/postgres/schemas/organization-ai-providers';
import type { PostgresDBClient } from '@dory/shared';
import { buildAiProvidersViewModel, isGlobalAiProviderConfiguredFromEnv, isOrganizationAiProviderConfigured } from '@dory/ee/ai/organization-ai-providers';
import { getDefaultAiProviderBaseUrl } from '@dory/ee/ai/provider-options';

import migrations from '../../../../packages/database/src/pglite/migrations.json' with { type: 'json' };
import { embedQuery, listRetrievalModels, rerankDocuments, retrievalConfigsSchema, testRetrievalModel, validRetrievalModels } from '../../lib/server/ai/retrieval';

process.env.DS_SECRET_KEY = Buffer.alloc(32, 45).toString('base64');
const { PostgresOrganizationAiProvidersRepository } = await import('@dory/database/postgres/impl/organization-ai-providers');

const embedding: RetrievalProviderModel = { purpose: 'embedding', protocol: 'openai', model: 'fixture-embed', dimensions: 3, enabled: true, isDefault: true };
const cohere: RetrievalProviderModel = { purpose: 'rerank', protocol: 'cohere', model: 'fixture-cohere', dimensions: null, enabled: true, isDefault: true };
const jina: RetrievalProviderModel = { ...cohere, protocol: 'jina', model: 'fixture-jina', isDefault: false };
const signal = new AbortController().signal;

test('retrieval config enforces per-purpose defaults, protocol and endpoint isolation', () => {
    assert.equal(isGlobalAiProviderConfiguredFromEnv({ DORY_AI_PROVIDER: 'cohere', DORY_AI_API_KEY: 'fixture' }), false);
    assert.equal(getDefaultAiProviderBaseUrl('cohere'), 'https://api.cohere.com/v2');
    assert.equal(getDefaultAiProviderBaseUrl('jina'), 'https://api.jina.ai/v1');
    assert.equal(retrievalConfigsSchema.safeParse([embedding, cohere, jina]).success, true);
    assert.equal(retrievalConfigsSchema.safeParse([cohere, { ...jina, isDefault: true }]).success, false);
    assert.equal(retrievalConfigsSchema.safeParse([{ ...embedding, dimensions: 0 }]).success, false);
    assert.equal(retrievalConfigsSchema.safeParse([{ ...jina, dimensions: 3 }]).success, false);
    assert.equal(retrievalConfigsSchema.safeParse([{ ...cohere, enabled: false }]).success, false);
    assert.equal(retrievalConfigsSchema.safeParse([{ ...embedding, protocol: 'jina' }]).success, false);
    assert.equal(validRetrievalModels({ provider: 'codex-agent' }, [embedding]), false);
    assert.equal(validRetrievalModels({ provider: 'cohere' }, [embedding]), false);
    assert.equal(validRetrievalModels({ provider: 'openai-compatible', baseUrl: 'https://user:pass@example.org/v1' }, [embedding]), false);
    assert.equal(validRetrievalModels({ provider: 'openai-compatible', baseUrl: 'https://example.org/v1?key=secret' }, [embedding]), false);
    assert.equal(validRetrievalModels({ provider: 'openai-compatible', baseUrl: 'http://example.org/v1' }, [embedding]), false);
    assert.equal(validRetrievalModels({ provider: 'openai-compatible', baseUrl: 'https://example.org/v1' }, [embedding, cohere, jina]), true);
});

test('PGlite catalogs reuse encrypted credentials, check revisions and isolate chat/defaults by organization and purpose', async t => {
    const local = new PGlite();
    t.after(async () => local.close());
    for (const migration of migrations) await local.exec(migration.sql.join('\n'));
    const providers = new PostgresOrganizationAiProvidersRepository();
    const database = drizzle(local) as unknown as PostgresDBClient;
    await providers.init(database);
    const db = { organizationAiProviders: providers, apps: new PostgresAppsRepository(database) } as DBService;
    await t.test('AI grants persist within the exact principal, support upgrades and revoke all approved field sets', async () => {
        const scope = { organizationId: 'team', userId: 'person', appId: 'app', connectionId: 'source' };
        const store = db.apps.backend;
        await store.approveAi(scope, 'caption', 10);
        const grant = await new PostgresAppsRepository(database).backend.aiGrant(scope, 'caption');
        assert.ok(grant?.id);
        assert.equal(grant.maxCandidates, 10);
        for (const key of Object.keys(scope)) {
            assert.equal(await store.aiGrant({ ...scope, [key]: 'other' }, 'caption'), undefined);
        }
        assert.equal(await store.aiGrant(scope, 'description'), undefined);
        await store.approveAi(scope, 'caption', 20);
        await store.approveAi(scope, 'caption', 5);
        assert.deepEqual(await store.aiGrant(scope, 'caption'), { id: grant.id, maxCandidates: 20 });
        await store.approveAi(scope, 'description', 5);
        const other = { ...scope, userId: 'other' };
        await store.approveAi(other, 'caption', 5);
        await store.revokeAi(scope);
        assert.equal(await store.aiGrant(scope, 'caption'), undefined);
        assert.equal(await store.aiGrant(scope, 'description'), undefined);
        assert.equal((await store.aiGrant(other, 'caption')).maxCandidates, 5);
        await store.uninstall(scope.appId, { organizationId: scope.organizationId });
        assert.equal(await store.aiGrant(other, 'caption'), undefined);
    });
    const requests: { path?: string; auth?: string; data: Record<string, unknown> }[] = [];
    const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const data = JSON.parse(Buffer.concat(chunks).toString());
        requests.push({ path: req.url, auth: req.headers.authorization, data });
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/v1/embeddings') {
            if (data.input === 'fail') {
                res.statusCode = 403;
                res.end('sensitive-provider-error');
                return;
            }
            res.end(JSON.stringify({ data: [{ embedding: data.input === 'short' ? [0, 1] : [1, 0, 0] }] }));
            return;
        }
        res.end(JSON.stringify({ results: data.documents.map((_: unknown, i: number) => ({ index: data.query === 'duplicates' ? 0 : i, relevance_score: i * 0.25 })) }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = 'http://127.0.0.1:' + address.port + '/v1';
    const organizationId = 'team';
    const credentials = { provider: 'openai-compatible' as const, apiKey: 'local-fixture-credential', baseUrl };
    const account = await providers.create({ ...credentials, organizationId, model: 'chat', isDefault: true, retrievalModels: [embedding, cohere, jina] });
    const catalog = await listRetrievalModels(db, organizationId);
    assert.equal(catalog.length, 3);
    assert.doesNotMatch(JSON.stringify(catalog), /local-fixture-credential|127\.0\.0\.1|baseUrl|apiKey|keyHint/);
    const store = await local.query<{ api_key_encrypted: string }>('SELECT api_key_encrypted FROM organization_ai_providers');
    assert.ok(store.rows[0].api_key_encrypted && !store.rows[0].api_key_encrypted.includes(credentials.apiKey));
    assert.deepEqual(await listRetrievalModels(db, 'other-team'), []);
    const byId = (model: string) => {
        const entry = catalog.find(row => row.model === model);
        assert.ok(entry);
        return [entry.id, entry.revision] as const;
    };
    const ref = byId(embedding.model);
    assert.deepEqual(await embedQuery(db, organizationId, ...ref, 'triangle', signal), [1, 0, 0]);
    const docs = ['circle', 'triangle'];
    for (const model of [cohere, jina]) {
        assert.deepEqual(await rerankDocuments(db, organizationId, ...byId(model.model), 'triangle', docs, signal), [
            { index: 1, score: 0.25 },
            { index: 0, score: 0 },
        ]);
    }
    assert.equal(requests[0].path, '/v1/embeddings');
    assert.equal(requests[1].path, '/v1/rerank');
    assert.deepEqual(requests[0].data, { model: embedding.model, input: 'triangle', encoding_format: 'float', dimensions: 3 });
    assert.equal(requests[1].data.return_documents, undefined);
    assert.equal(requests[2].data.return_documents, false);
    assert.ok(requests.every(request => request.auth === 'Bearer ' + credentials.apiKey));
    await assert.rejects(embedQuery(db, 'other-team', ...ref, 'triangle', signal), /AI_MODEL_UNAVAILABLE/);
    await assert.rejects(embedQuery(db, organizationId, ...byId(jina.model), 'triangle', signal), /AI_MODEL_UNAVAILABLE/);
    await assert.rejects(embedQuery(db, organizationId, ...ref, 'triangle', AbortSignal.abort()), { name: 'AbortError' });
    await assert.rejects(
        embedQuery(db, organizationId, ...ref, 'triangle', signal, async () => {
            throw Error('sensitive-database-error');
        }),
        { message: 'AI_CONSENT_REQUIRED' },
    );
    assert.equal(requests.length, 3);
    await assert.rejects(embedQuery(db, organizationId, ...ref, 'short', signal), /AI_DIMENSION_MISMATCH/);
    await assert.rejects(embedQuery(db, organizationId, ...ref, 'fail', signal), { message: 'AI_SERVICE_UNAVAILABLE' });
    await assert.rejects(rerankDocuments(db, organizationId, ...byId(cohere.model), 'duplicates', docs, signal), /INVALID_AI_RESPONSE/);
    const sample = await testRetrievalModel(credentials, embedding, signal);
    assert.equal(sample.dimensions, 3);
    assert.ok(sample.elapsedMs >= 0);
    const ranking = await testRetrievalModel(credentials, jina, signal);
    assert.deepEqual(ranking.ranking?.[0], { document: 'Amber circle', score: 0.5 });
    await providers.update({ organizationId, id: account.id, baseUrl: baseUrl + '/updated' });
    await assert.rejects(embedQuery(db, organizationId, ...ref, 'triangle', signal), /AI_MODEL_UNAVAILABLE/);
    await providers.update({ organizationId, id: account.id, baseUrl, retrievalModels: [{ ...embedding, enabled: false, isDefault: false }, cohere] });
    await assert.rejects(embedQuery(db, organizationId, ...ref, 'triangle', signal), /AI_MODEL_UNAVAILABLE/);
    const separate = await providers.create({ ...credentials, organizationId, model: '', isDefault: true, retrievalModels: [embedding, { ...jina, isDefault: true }] });
    assert.equal(isOrganizationAiProviderConfigured(separate), false);
    assert.equal((await providers.getDefault(organizationId))?.id, account.id);
    const view = buildAiProvidersViewModel({ organizationProviders: await providers.list(organizationId, true) });
    assert.equal(view.providers.find(row => row.id === separate.id)?.status, 'enabled');
    assert.equal(view.providers.find(row => row.id === separate.id)?.retrievalModels?.length, 2);
    assert.deepEqual(
        (await listRetrievalModels(db, organizationId))
            .filter(row => row.isDefault)
            .map(row => row.model)
            .sort(),
        [embedding.model, jina.model],
    );
    await providers.update({ organizationId, id: account.id, enabled: false });
    await providers.delete(organizationId, separate.id);
    assert.deepEqual(await listRetrievalModels(db, organizationId), []);
    const rows = await local.query('SELECT * FROM retrieval_provider_models WHERE config_id=$1', [separate.id]);
    assert.equal(rows.rows.length, 0);
});
