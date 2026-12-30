import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { encrypt } from '@dory/shared/utils/crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { ActionContext } from '@dory/actions';
import type { PluginRequest } from '@dory/app-host/work-agent';
import type { DBService } from '@dory/database';
import { organizationPermissionMap, organizationStatements } from '@dory/shared/types/organization';
import type { KnowledgeInspection, KnowledgeTableSchema } from '@dory/shared/types/knowledge-document-draft';
import { createWorkDriver } from '../../../../packages/app-host/tests/fixtures/work-driver';
import type { WebActionServices } from '@/lib/actions/server/types';
import type { OrganizationAccess } from '@/lib/server/authz/types';
import { renderDraft } from '@/lib/server/knowledge-document-draft';
import { compareEvidence, compareKnowledgeTable, updatedEvidence, updateSchemaMarkdown } from '@/lib/server/knowledge-schema-diff';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('partial, sampled, missing and differently authorized metadata never prove a deletion', () => {
    const schema: KnowledgeTableSchema = {
        origin: 'declared',
        coverage: 'complete',
        access: 'test',
        columns: [
            { name: 'x', type: 'int' },
            { name: 'y', type: 'int' },
        ],
    };
    const next = { ...schema, columns: [{ name: 'x', type: 'text' }] };
    const compare = (current?: KnowledgeTableSchema, prior = schema) => compareKnowledgeTable('', { name: 'orders', schema: prior }, current).map(c => c.kind);
    assert.deepEqual(compare(next), ['changed', 'removed']);
    assert.deepEqual(compare({ ...next, origin: 'sampled' }), ['changed', 'unknown']);
    assert.deepEqual(compare({ ...next, coverage: 'partial' }), ['changed', 'unknown']);
    assert.deepEqual(compare(next, { ...schema, origin: 'unknown' }), ['changed', 'unknown']);
    assert.deepEqual(compare({ ...next, access: 'other' }), ['unknown']);
    assert.deepEqual(compare(), ['unknown']);
    assert.deepEqual(compare({ ...next, columns: [] }), ['unknown']);
    assert.equal(compareKnowledgeTable('', { name: 'orders' }, next)[0].kind, 'unknown');
    const evidence = { database: '', references: [], tables: [{ name: 'orders', digest: 'digest', schema }] };
    const partial = [{ name: 'orders', database: '', schema: { ...next, coverage: 'partial' as const } }];
    assert.deepEqual(updatedEvidence(evidence, partial).tables[0].schema?.columns, [...next.columns, schema.columns[1]]);
});

test('Desktop Knowledge reads only plugin metadata without SQL, generates Markdown, previews drift and validates the chosen Work context', async t => {
    const previous = process.env.DORY_RUNTIME;
    const home = await mkdtemp(join(tmpdir(), 'knowledge-test-'));
    const workspace = process.env.DORY_DESKTOP_USER_DATA_PATH;
    process.env.DORY_DESKTOP_USER_DATA_PATH = home;
    t.after(async () => {
        if (workspace === undefined) delete process.env.DORY_DESKTOP_USER_DATA_PATH;
        else process.env.DORY_DESKTOP_USER_DATA_PATH = workspace;
        await rm(home, { recursive: true, force: true });
    });
    const descriptors = ['connected', 'send'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
    t.after(() => {
        if (previous === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = previous;
        for (const [key, d] of descriptors)
            if (d) Object.defineProperty(process, key, d);
            else Reflect.deleteProperty(process, key);
    });
    process.env.DORY_RUNTIME = 'desktop';
    const { writeDesktopAuthSnapshot } = await import('@/lib/auth/desktop-auth-snapshot');
    const profile = (activeOrganizationId: string) =>
        writeDesktopAuthSnapshot({ user: { id: 'user', name: 'User', email: null, emailVerified: false, image: null }, activeOrganizationId, organization: null });
    const { openKnowledgeCatalog, metadataColumns } = await import('@/lib/server/knowledge-metadata');
    const { inspectKnowledgeSchema, knowledgeInspection, schemaPreview } = await import('@/lib/server/knowledge-schema-checks');
    const { executeAction } = await import('@/lib/actions/server/execute');
    const { draftDigest } = await import('@/lib/server/knowledge-document-generation');
    const driver = createWorkDriver('invoices');
    const source = driver.info;
    const { id: connectionId, driverId: engine, name } = source;
    const scope = { organizationId: 'org', userId: 'user', knowledgeModelId: 'library', connectionId };
    const access: OrganizationAccess = {
        organization: null,
        source: 'local',
        organizationId: scope.organizationId,
        userId: scope.userId,
        isMember: true,
        role: 'owner',
        sourceScope: null,
        permissions: organizationPermissionMap(organizationStatements),
    };
    access.permissions.work.read = false;
    access.permissions.sql.read = false;
    let calls = 0;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: async ({ id, type, input, userId, organizationId }: { id: string; type: string; input: PluginRequest; userId: string; organizationId: string }) => {
            calls++;
            assert.equal(type, 'dory:plugin-request');
            assert.equal(userId, scope.userId);
            assert.equal(organizationId, scope.organizationId);
            const reply = (result?: unknown) => process.emit('message', { type: 'dory:plugin-result', id, result }, undefined);
            if (input.operation === 'list') return reply([source]);
            assert.equal(input.connectionId, source.id);
            assert.equal(input.revision, source.revision);
            if (input.operation === 'describe') return reply({ read: [{ method: 'listTables' }, { method: 'describeTable' }] });
            assert.ok(input.operation === 'read' && input.call);
            const { method, params } = input.call;
            assert.ok(method === 'listTables' || method === 'describeTable');
            assert.deepEqual(params, method === 'listTables' ? {} : { table: 'orders', metadata: true });
            return reply(await driver.read(method, JSON.stringify(params)));
        },
    });
    const selection = { connectionMode: 'manual', connectionIds: [connectionId], knowledgeMode: 'manual', knowledgeModelId: scope.knowledgeModelId };
    const metadata = { source: 'internal_chat', chatId: 'chat', analysisScope: selection };
    let projectPermits = true;
    let content = '';
    let inspection: KnowledgeInspection | undefined;
    let failure: string | null = null;
    let written = 0;
    let lease = true;
    const checkedAt = new Date();
    const db = {
        organizations: { resolveAnonymousAccess: async () => access },
        knowledge: {
            listModels: async () => [{ id: scope.knowledgeModelId, name: 'Orders', dataSources: [{ connectionId, engine, name }] }],
            createDocumentBatch: async (input: { topics: ReturnType<typeof renderDraft> }) => {
                assert.match(input.topics[0].documents[0].contentText, /Only valid orders count\.$/);
                return [{ id: 'orders', folderId: 'orders' }];
            },
            getKnowledgeSource: async () => ({ contentText: content, connectionId, currentRevision: doc.revision }),
            createKnowledgeSource: async (input: { contentText: string }) => {
                assert.equal(input.contentText, 'Count valid orders only.');
                written++;
                return { id: 'saved' };
            },
            schemaChecks: {
                source: async () => ({ engine, name }),
                documents: async () => [doc],
                read: async () => ({ schemaInspection: inspection, schemaCheckedAt: checkedAt, schemaFailure: failure }),
                claim: async () => (lease ? { token: 'lease', previous: inspection, scheduledBy: scope.userId } : null),
                finish: async (_scope: unknown, _token: string, data: KnowledgeInspection | string) => {
                    if (typeof data === 'string') {
                        failure = data;
                        return;
                    }
                    failure = null;
                    inspection = data;
                },
            },
        },
        works: { getById: async () => ({ metadata }) },
        artifacts: {
            get: async () => ({
                connectionId,
                workId: 'work',
                status: 'ready',
                type: 'result_set',
                sourceResultSetId: 'result',
                resultSet: { id: 'result', status: 'success', pluginSource: source },
            }),
        },
        chat: { readSession: async () => ({ metadata, type: 'global', projectId: 'project' }) },
        workProjects: { get: async () => ({ connectionIds: [connectionId], knowledgeModelIds: projectPermits ? [scope.knowledgeModelId] : [] }) },
    } as unknown as DBService;
    const catalog = await openKnowledgeCatalog(db, scope, { access, write: true });
    assert.deepEqual(await catalog.databases(), []);
    await assert.rejects(catalog.tables('fabricated'));
    const tables = await catalog.tables('');
    assert.deepEqual(tables.names, ['orders']);
    await assert.rejects(tables.describe('other'));
    const facts = await tables.describe('orders');
    assert.equal(facts.schema?.coverage, 'complete');
    const basic = await createWorkDriver('basic', false).read('describeTable', '{"table":"orders","metadata":true}');
    assert.equal(metadataColumns('data' in basic ? basic.data : null).origin, 'unknown');
    assert.throws(() =>
        metadataColumns([
            { name: 'x', type: 'text' },
            { name: 'x', type: 'text' },
        ]),
    );
    const markdown = renderDraft(
        JSON.stringify({
            topics: [
                {
                    name: 'Orders',
                    documents: [
                        {
                            title: 'Revenue',
                            introduction: 'Count valid orders only.',
                            tables: [0],
                            citations: [],
                            questions: [],
                        },
                    ],
                },
            ],
        }),
        { name, database: '' },
        [facts],
        [],
        key => key,
    )[0].documents[0];
    assert.doesNotMatch(markdown.contentText, /Orders \/|discount/);
    content = markdown.contentText;
    const doc = { fileName: markdown.fileName, id: 'orders', revision: 1, evidence: { ...markdown.evidence, connectionId } };
    const ctx: ActionContext<WebActionServices> = { ...scope, services: { db }, access, actor: { type: 'user', scopes: ['read', 'write'] }, runtime: 'desktop' };
    const proof = await encrypt(draftDigest(scope, scope.knowledgeModelId, connectionId, markdown));
    const batch = { knowledgeModelId: 'library', connectionId, batchId: randomUUID(), folderId: null, elapsedMs: 5 };
    const saveDraft = (contentText: string) =>
        executeAction(ctx, 'knowledge.createDocumentBatch', {
            ...batch,
            topics: [{ name: 'Orders', documents: [{ ...markdown, proof, contentText, definition: 'Only valid orders count.' }] }],
        });
    assert.deepEqual((await saveDraft(content)).data, { documents: [{ id: 'orders', folderId: 'orders' }] });
    await assert.rejects(saveDraft('Unsigned body'));
    await inspectKnowledgeSchema(db, scope, 'auto');
    assert.deepEqual((await knowledgeInspection(db, scope)).changes, []);
    driver.addDiscount();
    const beforeRestore = calls;
    profile('other');
    await inspectKnowledgeSchema(db, scope, 'scheduled');
    assert.equal(failure, 'unavailable');
    assert.equal(calls, beforeRestore);
    profile('org');
    await inspectKnowledgeSchema(db, scope, 'scheduled');
    const updated = await knowledgeInspection(db, scope);
    assert.deepEqual(
        updated.changes[0].fields.map(c => c.field),
        ['discount_amount'],
    );
    assert.deepEqual(await knowledgeInspection(db, scope), updated);
    const preview = await schemaPreview(db, scope, doc.id);
    assert.match(preview.contentText, /discount\\_amount/);
    assert.match(preview.contentText, /Count valid orders only\./);
    assert.deepEqual(compareEvidence(preview.evidence, inspection!), []);
    assert.equal(content, markdown.contentText);
    assert.equal(updateSchemaMarkdown(preview.contentText, updated.changes[0].fields), preview.contentText);
    lease = false;
    const before = calls;
    await inspectKnowledgeSchema(db, scope, 'scheduled');
    assert.equal(calls, before);
    access.permissions.work.read = true;
    const save = async (connectionId: string) =>
        (
            await executeAction(ctx, 'knowledge.saveResultDefinition', {
                knowledgeModelId: 'library',
                connectionId,
                artifactId: 'result',
                fileName: 'Revenue.md',
                contentText: 'Count valid orders only.',
            })
        ).data;
    assert.deepEqual(await save(connectionId), { id: 'saved' });
    await assert.rejects(save('app_wrong'));
    projectPermits = false;
    await assert.rejects(save(connectionId));
    projectPermits = true;
    access.permissions.knowledge.write = false;
    await assert.rejects(save(connectionId));
    assert.equal(written, 1);
    access.permissions.knowledge.write = true;
    access.sourceScope = { read: [], write: [] };
    const count = calls;
    await assert.rejects(openKnowledgeCatalog(db, scope, { access, write: true }));
    assert.equal(calls, count);
});
