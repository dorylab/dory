import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isReadOnlyPostgresStatement } from '@/lib/server/postgres-sql-safety';
import { parsePostgresSql } from '@/lib/server/sql-splitter';

// A stored query may have been written by a different actor. Accept a conservative
// subset of SELECT, in addition to the connection-specific read-only checks.
const supportedFunctions = new Set([
    'abs',
    'avg',
    'ceil',
    'coalesce',
    'concat',
    'count',
    'date',
    'date_part',
    'date_trunc',
    'datetime',
    'dense_rank',
    'floor',
    'ifnull',
    'julianday',
    'lag',
    'lead',
    'length',
    'lower',
    'max',
    'min',
    'nullif',
    'rank',
    'round',
    'row_number',
    'strftime',
    'substr',
    'substring',
    'sum',
    'trim',
    'upper',
]);
function supportedExpression(value: unknown): boolean {
    if (!value || typeof value !== 'object') return true;
    if ('FuncCall' in value) {
        const { funcname } = value.FuncCall as { funcname?: Array<{ String?: { sval?: string } }> };
        if (funcname?.length !== 1 || !supportedFunctions.has(funcname[0]?.String?.sval ?? '')) return false;
    }
    if ('RangeFunction' in value || 'RangeTableFunc' in value) return false;
    return Object.values(value).every(supportedExpression);
}

export async function validateRefreshQuery(sql: string) {
    try {
        if (sql.length <= 100_000 && /^\s*(select|with)\b/i.test(sql) && (await isReadOnlyPostgresStatement(sql))) {
            const statement = (await parsePostgresSql(sql)).stmts?.[0]?.stmt;
            if (statement && 'SelectStmt' in statement && supportedExpression(statement)) return;
        }
    } catch {
        // A parser error must not fall back to executing a dialect-specific command.
    }
    throw new DatabaseError('Refresh requires one supported read-only SELECT per result.', 400);
}
