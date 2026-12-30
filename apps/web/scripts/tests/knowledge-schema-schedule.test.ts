import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { DBService } from '@dory/database';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('a revoked Web schedule pauses before it opens the data source', async t => {
    const previous = process.env.DORY_RUNTIME;
    t.after(() => {
        if (previous === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = previous;
    });
    process.env.DORY_RUNTIME = 'web';
    const { runKnowledgeChecks } = await import('@/lib/server/knowledge-schema-checks');
    const row = { organizationId: 'org', knowledgeModelId: 'model', connectionId: 'app_orders', userId: 'author' };
    let calls = 0;
    const db = {
        organizations: { resolveAccess: async () => null },
        knowledge: {
            schemaChecks: {
                due: async () => [row],
                claim: async () => ({ scheduledBy: 'author', token: 'lease' }),
                finish: async (_scope: unknown, token: string, result: string) => {
                    assert.equal(token, 'lease');
                    assert.equal(result, 'paused');
                    calls++;
                },
            },
        },
    } as unknown as DBService;
    await runKnowledgeChecks(db);
    assert.equal(calls, 1);
});
