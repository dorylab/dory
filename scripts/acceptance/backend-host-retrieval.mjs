// Runs in the network-isolated Linux App Host test. Only the credential and
// grant stores are in memory. The model adapters make real loopback requests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readRerankDocuments } from '@dory/app-host/client';
import { callAi, manageAi } from '../../apps/web/lib/server/apps/backend-ai.ts';

export async function verifyRetrieval(host, scope, session, invoke) {
    const server = (await import(new URL('retrieval-server.mjs', import.meta.url))).fixtureServer();
    const requests = [];
    server.on('request', req => requests.push(req.url));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const provider = {
            provider: 'openai-compatible',
            id: randomUUID(),
            organizationId: scope.organizationId,
            enabled: true,
            hasKey: false,
            baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
            retrievalModels: [
                { model: 'crc32-words-64', purpose: 'embedding', protocol: 'openai', enabled: true, dimensions: 64, isDefault: true },
                { model: 'term-overlap', purpose: 'rerank', protocol: 'jina', enabled: true, dimensions: null, isDefault: true },
            ],
        };
        const grants = new Map();
        const logs = [];
        const ctx = {
            ...scope,
            manifest: session.manifest,
            connectionId: session.connection.id,
            canExport: true,
            check: () => host.session(scope, session.sessionId),
            signal: AbortSignal.timeout(65000),
            db: {
                organizationAiProviders: {
                    list: async org => (org === scope.organizationId ? [provider] : []),
                    resolveRetrieval: async (org, id, purpose, model) => {
                        assert.equal(org, scope.organizationId);
                        assert.equal(id, provider.id);
                        return { provider, retrieval: provider.retrievalModels.find(m => m.purpose === purpose && m.model === model) };
                    },
                },
                apps: {
                    backend: {
                        approveAi: async (_, key, maxCandidates) => grants.set(key, { id: randomUUID(), maxCandidates }),
                        aiGrant: async (_, key) => grants.get(key),
                        revokeAi: async () => grants.clear(),
                        audit: async (_, entry) => logs.push(entry),
                    },
                },
            },
        };
        const run = (method, input) =>
            invoke(method, input, (procedure, name, args, driver) => callAi(ctx, procedure, randomUUID(), name, args, data => readRerankDocuments(session, data, driver)));
        const models = await run('listModels', {});
        assert.equal(models.length, 2);
        assert.doesNotMatch(JSON.stringify(models), /127\.0\.0\.1|apiKey|baseUrl/);
        const table = 'words';
        const { version } = await run('describeSnapshot', { table });
        const text = 'red triangle';
        const select = purpose => {
            const { id, revision } = models.find(m => m.purpose === purpose);
            return { modelId: id, revision, text, table, version };
        };
        const query = { ...select('embedding'), column: 'vector' };
        await assert.rejects(run('embedQuery', query), /AI_CONSENT_REQUIRED/);
        assert.equal(requests.length, 0);
        await manageAi(ctx, { action: 'ai.approve', request: { purpose: 'embedding', ...query } });
        const vector = await run('embedQuery', query);
        assert.equal(vector.length, 64);
        const { rows } = await run('searchRows', {
            table,
            version,
            columns: ['title'],
            mode: 'hybrid',
            vectorColumn: 'vector',
            textColumn: 'body',
            generated: true,
            metric: 'cosine',
            vector,
            text,
            limit: 5,
        });
        assert.equal(rows.length, 5);
        const rank = { ...select('rerank'), fields: ['body'] };
        await manageAi(ctx, { action: 'ai.approve', request: { ...rank, purpose: 'rerank', candidateK: 5 } });
        const params = { ...rank, rowIds: rows.map(row => row.rowId) };
        await assert.rejects(run('rerankRows', { ...params, fields: ['title'] }), /AI_CONSENT_REQUIRED/);
        const scores = await run('rerankRows', params);
        assert.equal(scores.length, 5);
        assert.equal(scores[0].score, 1);
        await manageAi(ctx, { action: 'ai.revoke' });
        await assert.rejects(run('rerankRows', params), /AI_CONSENT_REQUIRED/);
        assert.deepEqual(requests, ['/v1/embeddings', '/v1/rerank']);
        assert.ok(logs.length >= 2);
        assert.ok(!JSON.stringify(logs).includes(text));
        console.error('Verified AI consent, embedding, hybrid search, projected reranking and revocation');
    } finally {
        server.close();
    }
}
