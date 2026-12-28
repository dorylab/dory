import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import type { AppContext } from '@/lib/server/apps/service';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { NextRequest } from 'next/server';
import { z } from 'zod';

const lance = process.env.DORY_STUDIO_TEST_LANCE;
test('Work Studio actions use the installed drivers and review every change to the demo orders', { skip: !lance }, async t => {
    const require = createRequire(import.meta.url);
    const serverOnlyPath = require.resolve('server-only');
    require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'ws-')));
    const storage = join(dir, 'apps');
    const root = join(dir, 'datasets');
    t.after(() => rm(dir, { recursive: true, force: true }));
    for (const file of ['installed', 'registry.json']) await cp(join('localdata/apps', file), join(storage, file), { recursive: true });
    await cp(join(lance!, 'orders.lance'), join(root, 'demo/orders.lance'), { recursive: true });
    Object.assign(process.env, {
        NODE_ENV: 'development',
        DORY_RUNTIME: 'web',
        NEXT_PUBLIC_DORY_RUNTIME: 'web',
        DORY_APPS_ENABLED: 'true',
        DB_TYPE: 'pglite',
        PGLITE_DB_PATH: join(dir, 'db'),
        DORY_APPS_STORAGE_DIR: storage,
        DORY_APP_DATA_ROOT: root,
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        DORY_LOCAL_FILES_STORAGE_DIR: join(dir, 'files'),
    });
    delete process.env.DATABASE_URL;
    const { getClient } = await import('@dory/database/postgres/client');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    const schema = await import('@dory/database/postgres/schemas');
    const client = await getClient();
    const native = (client as unknown as { $client: PGlite }).$client;
    assert.ok(native instanceof PGlite);
    const database = drizzle({ client: native, schema });
    await migrate(database, { migrationsFolder: '../../packages/database/src/pglite/migrations' });
    const db = await (await import('@dory/database')).getDBService();
    const { getAppHost, stopAppHost } = await import('@/lib/server/apps/host');
    const { handleAppRequest } = await import('@/lib/server/apps/service');
    const { discoverDirectories } = await import('@/lib/server/apps/directory');
    const { resolveBackgroundAccess } = await import('@/lib/server/authz/background');
    const { validateAnalysisScope } = await import('@/lib/server/work-documents');
    const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
    const { prepareWorkWriteTurn } = await import('@/lib/server/work-writes');
    const { writeStatus } = await import('@/lib/server/work-write-access');
    const { decideWorkAction, withStudioOutcomes } = await import('@/lib/server/work-action-approval');
    const owner = { organizationId: 'org', userId: 'user' };
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: false });
    await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    const app: AppContext = {
        scope: owner,
        db: db.apps,
        host: await getAppHost(),
        admin: true,
        loginId: 'test',
        resolveAccess: (org, user) => resolveBackgroundAccess(db, org, user),
    };
    t.after(async () => {
        stopAppHost();
        await resetPgliteClient();
    });
    const esPort = z.coerce
        .number()
        .int()
        .min(1)
        .max(65535)
        .parse(process.env.DORY_STUDIO_TEST_ES_PORT ?? 9200);
    const mongoPort = z.coerce
        .number()
        .int()
        .min(1)
        .max(65535)
        .parse(process.env.DORY_STUDIO_TEST_MONGO_PORT ?? 27017);
    const sources = [];
    const handle = [...(await discoverDirectories()).keys()][0];
    for (const [driver, table, config] of [
        ['elasticsearch', 'dory-orders', { fields: { endpoint: `http://127.0.0.1:${esPort}`, auth: 'None', index: 'dory-orders', privateNetwork: 'true' } }],
        ['mongodb', 'dory_work.orders', { fields: { mode: 'URI', uri: `mongodb://127.0.0.1:${mongoPort}/dory_work`, database: 'dory_work', privateNetwork: 'true' } }],
        ['lancedb', 'orders', { handle }],
    ] as const) {
        const result = await handleAppRequest(app, { action: 'saveConnection', input: { appId: 'dory.' + driver + '-studio', name: driver, ...config } });
        sources.push({ driver, table, connectionId: z.object({ id: z.string() }).parse(result).id });
    }
    const ids = sources.map(s => s.connectionId);
    process.env.DORY_WORK_STUDIO_WRITE_IDS = ids.join(',');
    const analysisScope = await validateAnalysisScope(db, owner, { connectionIds: ids, connectionMode: 'manual', knowledgeMode: 'none' });
    assert.deepEqual(new Set(analysisScope.connectionIds), new Set(ids));
    for (const source of sources) {
        await t.test(source.driver, async () => {
            const sessionId = randomUUID();
            await db.chat.createGlobalSession({ ...owner, id: sessionId, metadata: { analysisScope } });
            const ctx = { db, ...owner, sessionId, req: new NextRequest('http://localhost/api/chat/work-writes') };
            const requestId = randomUUID();
            const work = await db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:' + sessionId,
                metadata: { source: 'internal_chat', chatId: sessionId, progressCheckpoints: true, workspaceActions: true, analysisScope },
            });
            const sdk = createChatAnalysis({
                db,
                ...owner,
                chatId: sessionId,
                requestId,
                connectionId: null,
                analysisScope,
                progressCheckpoints: true,
                workspaceActions: true,
                locale: 'en',
                requestOrigin: 'http://localhost:3000',
                signal: new AbortController().signal,
                resolveWork: async () => work,
                access: (await resolveBackgroundAccess(db, 'org', 'user')) ?? undefined,
            });
            const bind = await prepareWorkWriteTurn(ctx, requestId, { mode: 'ask' });
            assert.ok(bind);
            sdk.bindWorkWrites(bind(work.workId, 'message'));
            const invoke = async (name: string, input: Record<string, unknown>) =>
                sdk.tools[name]!.execute!(input, { toolCallId: randomUUID(), context: undefined, messages: [], abortSignal: new AbortController().signal });
            const listed = JSON.stringify(await invoke('listConnections', {}));
            for (const id of ids) assert.ok(listed.includes(id));
            const { driver } = source;
            const key = 'work_test_' + randomUUID();
            const query = (input: object) => invoke('dory_read', { operation: 'run', actionId: 'query.studioRead', input });
            const list = await query({ driver, connectionId: source.connectionId, operation: 'list_tables' });
            assert.ok(JSON.stringify(list).includes(source.table), JSON.stringify(list).slice(0, 300));
            const description = await query({ ...source, operation: 'describe' });
            assert.ok(JSON.stringify(description).includes('order_id'), JSON.stringify(description).slice(0, 300));
            const read = async (filter: Record<string, string>) => {
                const result = await query({ ...source, operation: 'query', columns: ['order_id', 'status'], filter, limit: 3 });
                return z.object({ ok: z.literal(true), data: z.object({ rows: z.array(z.record(z.string(), z.unknown())), version: z.number().optional() }) }).parse(result).data;
            };
            const sample = await read({ status: 'paid' });
            assert.equal(sample.rows.length, 3);
            assert.ok(sample.rows.every(row => JSON.stringify(row).includes('"status":"paid"')));
            const probe = () => read({ order_id: key });
            let snapshot = await probe();
            const values = { order_id: key, amount: 18, sku: 'coffee', region: 'east', quantity: 1, status: 'paid', ...(driver === 'lancedb' && { vector: [1, 1.8, 1] }) };
            const change = async (operation: string, fields?: object, approve = true, affected = 1) => {
                const version =
                    driver !== 'lancedb' && operation !== 'insert'
                        ? z.object({ data: z.object({ version: z.unknown() }) }).parse(await query({ ...source, operation: 'get_document', id: key })).data.version
                        : undefined;
                const target =
                    driver === 'lancedb'
                        ? { version: snapshot.version, ...(operation !== 'insert' && { id: snapshot.rows[0].rowId }) }
                        : { id: key, ...(version !== undefined && { version }) };
                const input = { ...source, operation, ...target, ...(fields && { values: fields }) };
                const result = await invoke('dory_write', { operation: 'run', actionId: 'query.studioChange', input });
                const { id } = z.object({ status: z.literal('pending'), id: z.string() }).parse(result);
                assert.ok((await writeStatus(ctx)).actions?.some(a => a.id === id && a.status === 'pending' && a.connectionName === driver));
                // The no-op already has both a version read and an independent post-approval probe.
                if (affected !== 0) assert.deepEqual(await probe(), snapshot);
                const decision = await decideWorkAction(ctx, id, approve);
                if (approve) assert.equal(decision?.status, 'success', JSON.stringify(decision));
                await assert.rejects(decideWorkAction(ctx, id, true));
                const saved = (await writeStatus(ctx)).actions?.find(a => a.id === id);
                assert.equal(saved?.status, approve ? 'success' : 'rejected');
                assert.equal(saved.input, undefined);
                assert.ok(saved.result?.kind === 'studio');
                const { verification, ...summary } = saved.result;
                assert.deepEqual(summary, { kind: 'studio', name: driver, connectionId: source.connectionId, operation, table: source.table, ...(approve && { affected }) });
                assert.equal(verification?.status, approve ? 'matched' : undefined, JSON.stringify(saved.result));
                if (approve && process.env.DORY_STUDIO_REQUIRE_MODEL) {
                    assert.ok(verification?.model, JSON.stringify(verification));
                    t.diagnostic([driver, operation, affected, verification.model].join(' '));
                }
                const history = [
                    {
                        id: 'reply',
                        role: 'assistant' as const,
                        parts: [{ type: 'tool-dory_write' as const, toolCallId: 'propose', state: 'output-available' as const, input, output: result }],
                    },
                ];
                const followup = await withStudioOutcomes(ctx, history, ids);
                assert.equal(followup[0].parts.length, approve ? 2 : 1);
                if (approve) assert.match(JSON.stringify(followup[0].parts.at(-1)), /matched/);
                assert.deepEqual(await withStudioOutcomes(ctx, history, []), history);
                // Elasticsearch search is near real time. Poll reads only, never repeat a submission.
                for (let attempt = 0; ; attempt++) {
                    snapshot = await probe();
                    if (
                        !approve ||
                        driver !== 'elasticsearch' ||
                        attempt >= 3 ||
                        (operation === 'delete' ? !snapshot.rows.length : JSON.stringify(snapshot.rows).includes(operation === 'insert' ? 'paid' : 'refunded'))
                    )
                        break;
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            };
            assert.equal(snapshot.rows.length, 0);
            await change('insert', { ...values, status: 'rejected' }, false);
            assert.equal(snapshot.rows.length, 0);
            await change('insert', values);
            assert.equal(snapshot.rows.length, 1);
            assert.match(JSON.stringify(snapshot.rows), /"status":"paid"/);
            if (driver === 'lancedb') {
                const stale = await invoke('dory_write', {
                    operation: 'run',
                    actionId: 'query.studioChange',
                    input: { ...source, operation: 'delete', version: sample.version, id: snapshot.rows[0].rowId },
                });
                const { id } = z.object({ status: z.literal('pending'), id: z.string() }).parse(stale);
                const decision = await decideWorkAction(ctx, id, true);
                assert.ok(decision && decision.status !== 'success');
                assert.deepEqual(await probe(), snapshot);
            }
            await change('update', { status: 'refunded' });
            assert.match(JSON.stringify(snapshot.rows), /"status":"refunded"/);
            if (driver === 'mongodb') await change('update', { status: 'refunded', amount: 18 }, true, 0);
            await change('delete');
            assert.equal(snapshot.rows.length, 0);
            await assert.rejects(query({ ...source, operation: 'query', connectionId: 'app_other' }), { code: 'SCOPE_MISMATCH', status: 403 });
            const target = driver === 'lancedb' ? { version: snapshot.version } : { id: key };
            const pending = await invoke('dory_write', {
                operation: 'run',
                actionId: 'query.studioChange',
                input: { ...source, operation: 'insert', ...target, values: { ...values, status: 'revoked' } },
            });
            const { id } = z.object({ status: z.literal('pending'), id: z.string() }).parse(pending);
            process.env.DORY_WORK_STUDIO_WRITE_IDS = ids.filter(i => i !== source.connectionId).join(',');
            try {
                const revoked = await decideWorkAction(ctx, id, true);
                assert.equal(revoked?.status, 'failed');
                assert.deepEqual(await probe(), snapshot);
            } finally {
                process.env.DORY_WORK_STUDIO_WRITE_IDS = ids.join(',');
            }
        });
    }
});
