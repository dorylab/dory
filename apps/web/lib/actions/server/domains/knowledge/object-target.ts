import { objectKey, objectKind, objectKinds, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { isPluginConnection } from '@getdory/app-protocol';
import { z } from 'zod';

import { denyKnowledgeSource, type openKnowledgeCatalog } from '@/lib/server/knowledge-metadata';

export const objectId = z
    .string()
    .min(1)
    .max(1024)
    .refine(value => !!value.trim() && !value.includes('\0'));
export const objectTargetSchema = z
    .object({
        connectionId: objectId,
        database: z.union([objectId, z.literal('')]),
        schema: objectId.nullable(),
        table: objectId.nullable(),
        catalog: objectId.nullish(),
        objectType: z.enum(objectKinds).optional(),
    })
    .refine(target => {
        switch (objectKind(target)) {
            case 'connection':
                return target.database === '' && !target.table && !target.schema && !target.catalog;
            case 'database':
                return !!target.database && !target.schema && !target.table;
            case 'schema':
                return !!target.database && !!target.schema && !target.table;
            default:
                return !!target.table && (!!target.database || (isPluginConnection(target.connectionId) && !target.schema));
        }
    });

type Catalog = Awaited<ReturnType<typeof openKnowledgeCatalog>>;

export async function dictionaryTables(catalog: Catalog, connectionId: string, database: string, kind: 'table' | 'view') {
    const tables = await catalog.tables(database, kind);
    const rows = tables.names.map(name => {
        const ref = tables.reference(name);
        if (!ref) denyKnowledgeSource();
        const target: KnowledgeTarget = { connectionId, database, schema: ref.schema ?? null, table: ref.name, ...(kind === 'view' && { objectType: kind }) };
        return { name, target };
    });
    return { tables, rows };
}

export async function dictionaryObjects(catalog: Catalog, connectionId: string, database: string) {
    const [tables, views, schemas] = await Promise.all([
        dictionaryTables(catalog, connectionId, database, 'table'),
        isPluginConnection(connectionId) ? null : dictionaryTables(catalog, connectionId, database, 'view'),
        catalog.schemas(database),
    ]);
    const rows = [...tables.rows, ...(views?.rows ?? [])];
    return { tables: rows, schemas: Array.from(new Set([...schemas, ...rows.flatMap(r => (r.target.schema ? [r.target.schema] : []))])) };
}

// Verify the whole batch before writing. A batch never describes individual tables or calls a model.
export async function validateObjectBatch(catalog: Catalog, connectionId: string, targets: KnowledgeTarget[]) {
    if (targets.some(t => t.connectionId !== connectionId)) denyKnowledgeSource();
    const children = targets.filter(t => objectKind(t) !== 'connection');
    if (!children.length) return;
    const names = new Set((await catalog.databases()).map(row => row.value));
    for (const database of new Set(children.map(t => t.database))) {
        if (!names.has(database) && !(database === '' && isPluginConnection(connectionId) && names.size === 0)) denyKnowledgeSource();
        const within = children.filter(t => t.database === database);
        // listDatabases/listTablesOnly currently have no catalog argument. A URL alone
        // cannot establish that a non-default catalog owns the same-named relation.
        if (within.some(t => t.catalog)) denyKnowledgeSource();
        if (within.every(t => objectKind(t) === 'database')) continue;
        const { tables, schemas } = await dictionaryObjects(catalog, connectionId, database);
        const keys = new Set(tables.map(t => objectKey(t.target)));
        for (const target of within) {
            if (target.table && !keys.has(objectKey(target))) denyKnowledgeSource();
            if (target.schema && !schemas.includes(target.schema)) denyKnowledgeSource();
        }
    }
}

// Names only. A failed/partial metadata request isn't evidence of deletion.
export async function missingObjectKeys(catalog: Catalog, connectionId: string, targets: KnowledgeTarget[]) {
    const names = new Set((await catalog.databases()).map(row => row.value));
    const groups = new Map<string, KnowledgeTarget[]>();
    for (const target of targets) {
        if (target.connectionId !== connectionId || target.catalog || objectKind(target) === 'connection') continue;
        const group = groups.get(target.database) ?? [];
        group.push(target);
        groups.set(target.database, group);
    }
    const missing: string[] = [];
    for (const [database, entries] of groups) {
        if (database && !names.has(database)) {
            missing.push(...entries.map(objectKey));
            continue;
        }
        if (!entries.some(t => t.table || t.schema)) continue;
        const rows = await dictionaryObjects(catalog, connectionId, database).catch(() => null);
        if (!rows) continue;
        const tables = new Set(rows.tables.map(item => objectKey(item.target)));
        for (const t of entries) {
            if (t.table ? !tables.has(objectKey(t)) : t.schema && !rows.schemas.includes(t.schema)) missing.push(objectKey(t));
        }
    }
    return missing;
}
