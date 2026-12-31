import { isMysqlFamilyConnectionType, isPostgresFamilyConnectionType, type DatabaseObjectRow } from '@dory/drivers/types';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { knowledgeTarget, targetKey } from '@/lib/knowledge-target';
import { parsePostgresSql } from '../sql-splitter';

type Reader = { organizationId: string; userId: string };

// A SQL RangeVar contains the relation name, but not whether it is a view.
// Ask the same authorized metadata operations used by the data dictionary.
export const relationCatalog = {
    async load(owner: Reader, input: { connectionId: string; database: string }): Promise<{ tables: DatabaseObjectRow[]; views: DatabaseObjectRow[] }> {
        const { listKnowledgeViewsOperation, listTablesOperation } = await import('@/lib/ai/tools/dory-tool-operations');
        const op = { organizationId: owner.organizationId, userId: owner.userId, currentConnectionId: input.connectionId, auditSource: 'dory_schema_metadata' as const };
        const [{ tables }, views] = await Promise.all([listTablesOperation(op, input), listKnowledgeViewsOperation(op, input)]);
        return { tables, views };
    },
};

// Cache only for this turn. Missing, ambiguous or inaccessible metadata must
// never silently turn a view into a new private entry for a same-named table.
export function createRelationResolver(owner: Reader) {
    const cache = new Map<string, Promise<Map<string, 'table' | 'view' | null>>>();
    async function catalog(connectionId: string, database: string, engine: string) {
        const { tables, views } = await relationCatalog.load(owner, { connectionId, database });
        const result = new Map<string, 'table' | 'view' | null>();
        for (const [kind, items] of [
            ['table', tables],
            ['view', views],
        ] as const) {
            for (const row of items) {
                const key = targetKey(knowledgeTarget({ connectionId, database, table: row.name, schema: row.schema }, engine));
                result.set(key, result.has(key) ? null : kind);
            }
        }
        return result;
    }
    return async (target: KnowledgeTarget, engine: string): Promise<KnowledgeTarget | null> => {
        if (!target.table || target.objectType) return target;
        if (!target.database || target.catalog || !engine) return null;
        const { connectionId, database } = target;
        const key = JSON.stringify([connectionId, database, engine]);
        if (!cache.has(key))
            cache.set(
                key,
                catalog(connectionId, database, engine).catch(() => new Map()),
            );
        const kind = (await cache.get(key)!).get(targetKey(target));
        return kind === 'view' ? { ...target, objectType: 'view' } : kind === 'table' ? target : null;
    };
}

// The Postgres parser folds unquoted identifiers. Retain the original case on
// engines where the folded spelling might point to an entirely different table.
export async function preserveIdentifiers(sql: string) {
    const { scan } = await import('libpg-query');
    const { tokens } = await scan(sql);
    const bytes = Buffer.from(sql);
    let start = 0;
    let result = '';
    for (const [i, token] of tokens.entries()) {
        if (token.tokenName !== 'IDENT' || !/[A-Z]/.test(token.text) || token.text.startsWith('"') || tokens[i + 1]?.text === '(') continue;
        result += bytes.subarray(start, token.start).toString('utf8') + '"' + token.text + '"';
        start = token.end;
    }
    return result + bytes.subarray(start).toString('utf8');
}

// The execution guard must handle a direct SELECT even when the model skips describe_table.
// Only accept actual relations in a parsed query. A CTE, SQL comment or string literal is not a table.
export async function queryTargets(connectionId: string, database: string, engine: string, sql: string): Promise<KnowledgeTarget[]> {
    if (!sql.trim() || sql.length > 64000) return [];
    const qualifiedDatabase = isMysqlFamilyConnectionType(engine) || engine === 'clickhouse';
    if (!qualifiedDatabase && !isPostgresFamilyConnectionType(engine) && !['duckdb', 'sqlite', 'cloudflare-d1', 'snowflake', 'sqlserver', 'oracle'].includes(engine)) return [];
    try {
        let source = qualifiedDatabase || engine === 'sqlite' || engine === 'cloudflare-d1' ? sql.replace(/\x60([\p{L}_][\p{L}_0-9]*)\x60/gu, '"$1"') : sql;
        if (!isPostgresFamilyConnectionType(engine) && /[A-Z]/.test(source)) source = await preserveIdentifiers(source);
        const { stmts } = await parsePostgresSql(source);
        const stmt = stmts?.[0]?.stmt;
        if (stmts?.length !== 1 || !stmt || !('SelectStmt' in stmt)) return [];
        const targets = new Map<string, KnowledgeTarget>();
        const aliases = new Set<string>();
        const qualified = new Set<string>();
        const stack: unknown[] = [stmt];
        while (stack.length > 0 && targets.size < 12) {
            const value = stack.pop();
            if (!value || typeof value !== 'object') continue;
            if ('CommonTableExpr' in value) {
                const cte = value.CommonTableExpr;
                if (cte && typeof cte === 'object' && 'ctename' in cte && typeof cte.ctename === 'string') aliases.add(cte.ctename);
            }
            if ('RangeVar' in value) {
                const rel = value.RangeVar;
                if (!rel || typeof rel !== 'object' || !('relname' in rel) || typeof rel.relname !== 'string') continue;
                const schema = 'schemaname' in rel && typeof rel.schemaname === 'string' ? rel.schemaname : null;
                const db = 'catalogname' in rel && typeof rel.catalogname === 'string' ? rel.catalogname : database;
                const target = knowledgeTarget(
                    { connectionId, database: qualifiedDatabase ? (schema ?? db) : db, schema: qualifiedDatabase ? null : schema, table: rel.relname },
                    engine,
                );
                if (target.database) {
                    targets.set(targetKey(target), target);
                    if (schema) qualified.add(targetKey(target));
                }
            } else stack.push(...Object.values(value));
        }
        return [...targets.values()].filter(t => t.table && (qualified.has(targetKey(t)) || !aliases.has(t.table)));
    } catch {
        // Dialect-specific SQL may be outside the grammar. Keep explicit catalog references only.
        return [];
    }
}

export function namedTargets(connectionId: string, database: string, engine: string, input: Record<string, unknown>): KnowledgeTarget[] {
    if (!database) return [];
    const base = { connectionId, database, ...(typeof input.catalog === 'string' && { catalog: input.catalog }) };
    const schema = typeof input.schema === 'string' ? input.schema : null;
    if (typeof input.table === 'string' && input.table) {
        return [knowledgeTarget({ ...base, schema, table: input.table, objectType: input.objectType === 'view' ? 'view' : undefined }, engine)];
    }
    if (Array.isArray(input.focusTables))
        return input.focusTables.slice(0, 12).flatMap((row: unknown) => {
            if (!row || typeof row !== 'object' || !('name' in row) || typeof row.name !== 'string') return [];
            return [
                knowledgeTarget(
                    {
                        ...base,
                        table: row.name,
                        objectType: 'objectType' in row && row.objectType === 'view' ? 'view' : undefined,
                        schema: 'schema' in row && typeof row.schema === 'string' ? row.schema : null,
                    },
                    engine,
                ),
            ];
        });
    return input.operation === 'list_tables' ? [knowledgeTarget({ ...base, schema, objectType: schema ? 'schema' : undefined }, engine)] : [];
}
