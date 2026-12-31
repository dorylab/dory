import { catalogTableReference } from '@dory/drivers/core/schema-graph';
import { normalizePostgresFamilyConnectionType } from '@dory/drivers/types';
import { objectKey, objectKind, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';

export function knowledgeTarget(
    input: Pick<KnowledgeTarget, 'connectionId' | 'database' | 'catalog' | 'objectType'> & { schema?: string | null; table?: string | null },
    engine: string,
): KnowledgeTarget {
    const { connectionId, database, table, catalog, objectType } = input;
    const base = { connectionId, database, ...(catalog && { catalog }), ...(objectType && { objectType }) };
    if (!table) return { ...base, schema: objectType === 'schema' ? (input.schema ?? null) : null, table: null };
    const { focus } = catalogTableReference({ name: table, schema: input.schema || undefined }, normalizePostgresFamilyConnectionType(engine));
    return { ...base, schema: focus.schema ?? null, table: focus.name };
}

// Preserve existing suggestion cooldowns for legacy database and table targets.
export function targetKey(target: KnowledgeTarget) {
    const { connectionId, database, schema, table } = target;
    if (!target.catalog && ['database', 'table'].includes(objectKind(target))) return JSON.stringify([connectionId, database, schema, table]);
    return objectKey(target);
}
