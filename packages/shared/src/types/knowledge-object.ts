export const objectKinds = ['connection', 'database', 'schema', 'table', 'view'] as const;
export type KnowledgeObjectKind = (typeof objectKinds)[number];

// The original database/table references omit objectType. Keep those references readable.
export type KnowledgeTarget = {
    connectionId: string;
    database: string;
    schema: string | null;
    table: string | null;
    objectType?: KnowledgeObjectKind;
    catalog?: string | null;
};

export function objectKind(target: KnowledgeTarget): KnowledgeObjectKind {
    return target.objectType ?? (target.table !== null ? 'table' : target.schema !== null ? 'schema' : target.database ? 'database' : 'connection');
}

export function objectKey(target: KnowledgeTarget): string {
    return JSON.stringify([target.connectionId, target.catalog ?? null, target.database, target.schema, objectKind(target), target.table]);
}

/** Outer to inner. Never invent a database for plugin sources with a flat catalog. */
export function objectParents(target: KnowledgeTarget): KnowledgeTarget[] {
    const { connectionId, catalog, database, schema } = target;
    const kind = objectKind(target);
    if (kind === 'connection') return [];
    const parents: KnowledgeTarget[] = [{ connectionId, database: '', schema: null, table: null, objectType: 'connection' }];
    const base = { connectionId, ...(catalog && { catalog }), database, table: null };
    if (database && kind !== 'database') parents.push({ ...base, schema: null });
    if (schema && kind !== 'schema') parents.push({ ...base, schema, objectType: 'schema' });
    return parents;
}

export type ObjectDocument = { sourceId: string; knowledgeModelId: string; target: KnowledgeTarget; contentText: string; revision: number };

// Applicability and visibility are independent. Legacy notes belong to their author.
export type ObjectMemory = {
    id: string;
    target: KnowledgeTarget;
    knowledgeModelId: string | null;
    text: string;
    revision: number;
    origin: 'sql' | 'chat' | 'manual';
    visibility?: 'personal' | 'team';
    updatedAt?: string;
    canEdit?: boolean;
};

export type ObjectKnowledge = { document: ObjectDocument | null; previousDocument?: ObjectDocument | null; memories: ObjectMemory[] };
export type KnowledgeObjectIndex = {
    target: KnowledgeTarget;
    hasDocument: boolean;
    memoryCount: number;
    shared?: boolean;
    personal?: boolean;
    updatedAt?: string | null;
};
