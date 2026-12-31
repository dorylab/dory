import assert from 'node:assert/strict';
import test from 'node:test';
import { objectKey, objectKind } from '@dory/shared/types/knowledge-object';

import { dictionaryObjects, missingObjectKeys, objectTargetSchema, validateObjectBatch } from '@/lib/actions/server/domains/knowledge/object-target';
import { authorizeSourceAction } from '@/lib/actions/server/source-access';
import type { openKnowledgeCatalog } from '@/lib/server/knowledge-metadata';

const table = { connectionId: 'db', database: 'sales', schema: 'analytics', table: 'orders' };
const schema = { ...table, table: null, objectType: 'schema' as const };
const connection = { ...table, database: '', schema: null, table: null, objectType: 'connection' as const };
const catalog = {
    databases: async () => [{ label: 'sales', value: 'sales' }],
    schemas: async () => ['empty'],
    async tables(_db: string, kind: string) {
        const names = kind === 'view' ? ['monthly'] : ['orders'];
        return { names, reference: (name: string) => ({ schema: 'analytics', name }), describe: () => assert.fail('adding objects must not describe columns') };
    },
} as unknown as Awaited<ReturnType<typeof openKnowledgeCatalog>>;

test('dictionary validates the actual hierarchy without accepting malformed object paths', () => {
    for (const target of [table, schema, connection, { ...schema, schema: null, objectType: 'database' }]) assert.ok(objectTargetSchema.safeParse(target).success);
    for (const target of [
        { ...schema, objectType: 'table' },
        { ...table, objectType: 'database' },
        { ...connection, table: 'x' },
        { ...schema, schema: null },
        { ...table, objectType: 'schema' },
    ])
        assert.ok(!objectTargetSchema.safeParse(target).success);
});
test('adding accepts only matching source, scope, object kind and live identifier', async () => {
    const { tables, schemas } = await dictionaryObjects(catalog, 'db', 'sales');
    assert.deepEqual(
        tables.map(t => objectKind(t.target)),
        ['table', 'view'],
    );
    assert.deepEqual(schemas, ['empty', 'analytics']);
    await validateObjectBatch(catalog, 'db', [connection, schema, table, { ...schema, schema: 'empty' }, tables[1].target]);
    for (const bad of [
        { ...table, connectionId: 'elsewhere' },
        { ...table, database: 'other' },
        { ...table, catalog: 'unverified' },
        { ...table, objectType: 'view' as const },
        { ...table, schema: 'other' },
        { ...schema, schema: 'missing' },
    ]) {
        await assert.rejects(validateObjectBatch(catalog, 'db', [table, bad]));
    }
});

test('validating 100 tables reads one set of names per kind without requesting columns', async () => {
    const names = Array.from({ length: 100 }, (_, i) => 'orders_' + i);
    const calls: string[] = [];
    const directory = {
        ...catalog,
        async tables(_database: string, kind: string) {
            calls.push(kind);
            return {
                names: kind === 'table' ? names : [],
                reference: (name: string) => ({ schema: 'analytics', name }),
                describe() {
                    assert.fail('unexpected request for columns');
                },
            };
        },
    } as unknown as typeof catalog;
    await validateObjectBatch(
        directory,
        'db',
        names.map(name => ({ ...table, table: name })),
    );
    assert.deepEqual(calls.sort(), ['table', 'view']);
});

test('missing objects require a comparable catalog and never fall back to same-named tables', async () => {
    const missing = { ...table, schema: 'other' };
    const missingView = { ...table, objectType: 'view' as const };
    const targets = [connection, schema, table, missing, missingView];
    assert.deepEqual(await missingObjectKeys(catalog, 'db', targets), [objectKey(missing), objectKey(missingView)]);
    const offline = {
        ...catalog,
        tables: async () => {
            throw Error('unavailable');
        },
    };
    assert.deepEqual(await missingObjectKeys(offline, 'db', targets), []);
});

test('only a signed-in member with shared write rights can affect shared bindings and team notes', async () => {
    const access = { isMember: true, sourceScope: { read: ['db'] }, permissions: { knowledge: { read: true, write: false } } };
    const context = {
        userId: 'me',
        organizationId: 'org',
        actor: { type: 'user', id: 'me' },
        runtime: 'web',
        access,
        services: {
            req: {},
            db: {
                connections: { getById: async () => ({ connection: { id: 'db' } }) },
                knowledge: { getModel: async () => ({ dataSources: [{ connectionId: 'db' }] }) },
            },
        },
    } as unknown as Parameters<typeof authorizeSourceAction>[0];
    const input = { knowledgeModelId: 'finance', target: table };
    await authorizeSourceAction(context, 'knowledge.removeObject', { ...input, personal: true });
    await authorizeSourceAction(context, 'knowledge.saveObjectMemory', { ...input, visibility: 'personal' });
    const writes: [string, unknown][] = [
        ['knowledge.saveObjectMemory', { ...input, visibility: 'team' }],
        ['knowledge.removeObject', input],
        ['knowledge.addObjects', { knowledgeModelId: 'finance', connectionId: 'db', targets: [table] }],
        ['knowledge.relinkObjectDocument', input],
        ['knowledge.deleteObjectDocument', input],
    ];
    for (const [action, body] of writes) await assert.rejects(authorizeSourceAction(context, action, body));
    access.permissions.knowledge.write = true;
    for (const [action, body] of writes) await authorizeSourceAction(context, action, body);
    await assert.rejects(
        authorizeSourceAction(context, 'knowledge.saveObjectMemory', { ...input, previousKnowledgeModelId: 'finance', target: { ...table, connectionId: 'other' } }),
    );
    await assert.rejects(authorizeSourceAction(context, 'knowledge.readObject', { ...input, target: { ...table, connectionId: 'other' } }));
});
