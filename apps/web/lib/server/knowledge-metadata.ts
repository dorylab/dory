import { createHash } from 'node:crypto';
import type { ActionAccess } from '@dory/actions';
import type { DBService } from '@dory/database';
import { catalogTableReference } from '@dory/drivers/core';
import { normalizePostgresFamilyConnectionType } from '@dory/drivers/types';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { KnowledgeTableSchema } from '@dory/shared/types/knowledge-document-draft';
import { isPluginConnection, tableMetadataSchema } from '@getdory/app-protocol';
import { z } from 'zod';

import {
    describeTableOperation,
    getSchemaGraphOperation,
    listDatabasesOperation,
    listKnowledgeSchemasOperation,
    listKnowledgeViewsOperation,
    listTablesOperation,
    type DoryToolOperationContext,
} from '@/lib/ai/tools/dory-tool-operations';

import { appPermissions } from './apps/permissions';
import { knowledgeMetadata, knowledgePlugins } from './apps/work-agent';
import { resolveBackgroundAccess } from './authz/background';
import { addConstraints, type TableFacts } from './knowledge-document-draft';

export type SchemaScope = { organizationId: string; userId: string; knowledgeModelId: string; connectionId: string };
type Access = ActionAccess & Pick<SchemaScope, 'organizationId' | 'userId'>;
const identifier = z.string().min(1).max(1024);
const methods = z.object({ read: z.array(z.object({ method: identifier })) });
const legacyColumns = z
    .array(z.object({ name: identifier, type: z.string().max(1024), nullable: z.boolean().optional() }))
    .min(1)
    .max(512);
const envelope = z.object({ data: z.unknown(), truncated: z.literal(false).optional() });

export function metadataColumns(value: unknown) {
    if (!Array.isArray(value)) return tableMetadataSchema.parse(value);
    const columns = legacyColumns.parse(value);
    if (new Set(columns.map(field => field.name)).size !== columns.length) throw new Error('Ambiguous columns.');
    return { columns, origin: 'unknown' as const, coverage: 'partial' as const };
}

export function denyKnowledgeSource(): never {
    throw new DatabaseError('Knowledge source unavailable.', 403);
}

export async function schemaAccess(db: DBService, scope: SchemaScope, write: boolean, access?: Access) {
    const current = access ?? (await resolveBackgroundAccess(db, scope.organizationId, scope.userId));
    if (
        !current ||
        current.userId !== scope.userId ||
        current.organizationId !== scope.organizationId ||
        !current.permissions.knowledge?.read ||
        (write && !current.permissions.knowledge.write) ||
        !appPermissions(current).canRead(scope.connectionId)
    )
        denyKnowledgeSource();
    const source = await db.knowledge.schemaChecks.source(scope, current.sourceScope?.read);
    if (!source) denyKnowledgeSource();
    return { access: current, source };
}

// Bind metadata to the observed grants and connection revision. Drivers never supply their own access stamp.
type Options = { write: boolean; access?: Access; signal?: AbortSignal; op?: DoryToolOperationContext };
async function liveSchemaAccess(db: DBService, scope: SchemaScope, options: Options) {
    const { access, source } = await schemaAccess(db, scope, options.write, options.access);
    return liveSource(db, access, scope.connectionId, options.signal, source.engine);
}

async function liveSource(db: DBService, access: Access, connectionId: string, signal?: AbortSignal, engine?: string) {
    const { organizationId, userId } = access;
    const stamp = (revision: string | number | undefined) =>
        createHash('sha256')
            .update(JSON.stringify([organizationId, userId, connectionId, revision, access.role, access.sourceScope?.read.slice().sort() ?? null]))
            .digest('hex');
    if (isPluginConnection(connectionId)) {
        const target = (await knowledgePlugins(db, access, signal)).find(item => item.id === connectionId);
        if (!target || (engine && target.driverId !== engine)) denyKnowledgeSource();
        return { access, engine: target.driverId, target, identity: stamp(target.revision) };
    }
    const connection = await db.connections.getById(organizationId, connectionId);
    if (!connection) denyKnowledgeSource();
    return { access, engine: engine ?? connection.connection.type, target: null, identity: stamp(connection.connection.configVersion) };
}

export async function assertSchemaIdentity(db: DBService, scope: SchemaScope, schemas: { schema?: KnowledgeTableSchema }[], write = true, signal?: AbortSignal) {
    const { identity } = await liveSchemaAccess(db, scope, { write, signal });
    if (schemas.some(t => t.schema && t.schema.access !== identity)) throw new DatabaseError('Review the current schema and source access.', 409);
}

export async function openKnowledgeCatalog(db: DBService, scope: SchemaScope, options: Options) {
    return openCatalog(db, scope.connectionId, await liveSchemaAccess(db, scope, options), options);
}

// Before the first binding there is no model to check. Require both data access and shared knowledge write access.
export async function openSourceCatalog(db: DBService, access: Access, connectionId: string, signal?: AbortSignal) {
    if (!access.permissions.knowledge?.read || !access.permissions.knowledge.write || !appPermissions(access).canRead(connectionId)) denyKnowledgeSource();
    return openCatalog(db, connectionId, await liveSource(db, access, connectionId, signal), { write: true, signal });
}

async function openCatalog(db: DBService, connectionId: string, live: Awaited<ReturnType<typeof liveSource>>, options: Options) {
    const { access, engine, target, identity } = live;
    const { organizationId, userId } = access;
    const signal = options.signal;
    const op = options.op ?? { organizationId, userId, currentConnectionId: connectionId, auditSource: 'dory_schema_metadata' as const };
    if (target) {
        const features = methods.parse(await knowledgeMetadata(db, access, target, 'describe', {}, signal));
        const has = (method: string) => features.read.some(item => item.method === method);
        if (!has('listTables') || !has('describeTable')) throw new Error('No readable catalog.');
        const read = async (method: 'listDatabases' | 'listTables' | 'describeTable', database?: string, table?: string) => {
            signal?.throwIfAborted();
            const result = await knowledgeMetadata(db, access, target, method, { ...(database && { database }), ...(table && { table, metadata: true }) }, signal);
            return envelope.parse(result).data;
        };
        return {
            schemas: async (_database: string): Promise<string[]> => [],
            databases: async () =>
                has('listDatabases')
                    ? z
                          .array(z.object({ database: identifier }))
                          .parse(await read('listDatabases'))
                          .map(({ database }) => ({ label: database, value: database }))
                    : [],
            async tables(database: string, kind: 'table' | 'view' = 'table') {
                if (kind === 'view') denyKnowledgeSource();
                if (has('listDatabases') !== Boolean(database)) throw new Error('Invalid database scope.');
                const names = z.array(identifier).parse(await read('listTables', database));
                const known = new Set(names);
                return {
                    names,
                    reference: (name: string) => ({ schema: null, name }),
                    async describe(name: string): Promise<TableFacts> {
                        if (!known.has(name)) throw new Error('Table unavailable.');
                        const { columns, origin, coverage } = metadataColumns(await read('describeTable', database, name));
                        return {
                            name,
                            comment: null,
                            foreignKeys: null,
                            columns: columns.map(c => ({ columnName: c.name, columnType: c.type, nullable: c.nullable })),
                            schema: { access: identity, coverage, origin, columns },
                        };
                    },
                    constraints: undefined,
                };
            },
        };
    }

    return {
        schemas: async (database: string) => (await listKnowledgeSchemasOperation(op, { connectionId, database })).map(s => s.value),
        databases: async () => (await listDatabasesOperation(op, { connectionId })).databases,
        async tables(database: string, kind: 'table' | 'view' = 'table') {
            signal?.throwIfAborted();
            if (!database) throw new Error('Choose a database.');
            const args = { database, connectionId };
            const tables = kind === 'view' ? await listKnowledgeViewsOperation(op, args) : (await listTablesOperation(op, args)).tables;
            const entries = new Map(
                tables.map(t => {
                    const ref = catalogTableReference(t, normalizePostgresFamilyConnectionType(engine));
                    // Some drivers return the schema separately, with duplicate short names.
                    const key = t.schema && !t.name.startsWith(t.schema + '.') ? t.schema + '.' + t.name : t.name;
                    return [key, { ...ref, comment: t.comment ?? null }] as const;
                }),
            );
            return {
                names: [...entries.keys()],
                reference: (name: string) => entries.get(name)?.focus,
                async describe(name: string): Promise<TableFacts> {
                    signal?.throwIfAborted();
                    const entry = entries.get(name);
                    if (!entry) throw new Error('Table unavailable.');
                    const { columns } = await describeTableOperation(op, { ...args, table: entry.identifier });
                    if (!columns.length) throw new Error('No readable columns.');
                    const schema: KnowledgeTableSchema = {
                        access: identity,
                        coverage: 'complete',
                        origin: 'declared',
                        columns: columns.map(c => ({ name: c.columnName, type: c.columnType ?? '', ...(typeof c.nullable === 'boolean' && { nullable: c.nullable }) })),
                    };
                    return {
                        name,
                        comment: entry.comment,
                        foreignKeys: null,
                        schema,
                        columns: columns.map(({ columnName, columnType, isPrimaryKey, nullable, isNullable, comment }) => ({
                            columnName,
                            columnType,
                            isPrimaryKey,
                            nullable,
                            isNullable,
                            comment,
                        })),
                    };
                },
                async constraints(facts: TableFacts[]) {
                    const focus = facts.map(f => entries.get(f.name)!.focus);
                    const graph = await getSchemaGraphOperation(op, { ...args, focusTables: focus, depth: 0, columnMode: 'all' }).catch(() => undefined);
                    addConstraints(facts, focus, graph?.graph);
                },
            };
        },
    };
}
