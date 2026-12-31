import type { MemoryHistoryRow } from '@dory/database/postgres/impl/knowledge';
import { isMysqlFamilyConnectionType, isPostgresFamilyConnectionType } from '@dory/drivers/types';
import type { MemorySample } from '@dory/shared/types/knowledge-memory';
import type { Node, ScanToken } from 'libpg-query';
import { validateRefreshQuery } from '@/lib/server/report-refresh-query';
import { parsePostgresSql } from '@/lib/server/sql-splitter';

const identifier = /^[\p{L}_][\p{L}\p{N}_]{0,62}$/u;
const sensitive = /(?:password|passwd|credential|private_?key|api_?key|secret|access_?token|authorization|bearer|\d{8,})/i;
const statusColumn = /(?:^|_)(?:status|state|type|kind)$/i;
const flagColumn = /^(?:is|has)_|_(?:flag|enabled)$/i;
const businessValues =
    /^(?:paid|unpaid|pending|completed?|refunded|cancelled|canceled|success|failed|active|inactive|deleted|archived|shipped|approved|rejected|draft|internal|external|test|demo|trial|free|open|closed|published|new|processing|returned|delivered|valid|invalid|expired)$/i;

export function safeValue(column: string, literal: string) {
    if (/^(?:true|false)$/i.test(literal)) return literal.toLowerCase();
    if (flagColumn.test(column) && /^[01]$/.test(literal)) return literal;
    if (statusColumn.test(column) && (/^[0-9]$/.test(literal) || (literal.startsWith("'") && literal.endsWith("'") && businessValues.test(literal.slice(1, -1))))) return literal;
    return null;
}

function sanitizedToken(token: ScanToken, previous: string[]) {
    const { tokenName, text } = token;
    const last = previous.at(-1);
    if (tokenName === 'SCONST' || tokenName === 'ICONST' || tokenName === 'FCONST') {
        if ((last === '/' || last === '*') && /^(?:100|1000|60|3600|86400)(?:\.0+)?$/.test(text)) return text;
        return last === '=' ? (safeValue(previous.at(-2)?.replaceAll('"', '') ?? '', text) ?? '?') : '?';
    }
    if (token.keywordKind) return sensitive.test(text) ? null : text.toLowerCase();
    if (tokenName === 'IDENT') {
        const value = text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
        return identifier.test(value) && !sensitive.test(value) ? text : null;
    }
    return /^(?:[(),.*+\-/=<>%]|!=|<>|<=|>=|::)$/.test(text) ? text : null;
}

// All supported engines must pass the same conservative, single-SELECT grammar.
// Discard dialect-specific quoting that could be interpreted differently by the lexer.
async function analyze(row: MemoryHistoryRow, dialect: string) {
    const mysql = isMysqlFamilyConnectionType(dialect);
    if (row.setIndex !== 0 || !row.sessionId || (row.dialect && row.dialect !== dialect)) return null;
    if (!mysql && !isPostgresFamilyConnectionType(dialect) && !['sqlite', 'cloudflare-d1', 'duckdb', 'clickhouse', 'sqlserver', 'oracle', 'snowflake'].includes(dialect))
        return null;
    if (!row.sql || row.sql.length > 16000 || /[\\\0$]|\/\*[!+]/.test(row.sql)) return null;
    if (!isPostgresFamilyConnectionType(dialect) && /["#]|--\S/.test(row.sql)) return null;
    if (row.database && (!identifier.test(row.database) || sensitive.test(row.database))) return null;
    try {
        let source = row.sql;
        if (mysql) {
            const { prepareMySqlExplain } = await import('@/lib/server/mysql-explain-safety');
            source = prepareMySqlExplain(source).sql;
        }
        if (mysql || dialect === 'clickhouse' || dialect === 'sqlite' || dialect === 'cloudflare-d1') {
            source = source.replace(/`([a-z_][a-z_0-9]*)`/gi, '"$1"');
        }
        const { scan } = await import('libpg-query');
        const tokens = (await scan(source)).tokens.filter(t => t.tokenName !== 'SQL_COMMENT' && t.tokenName !== 'C_COMMENT');
        if (tokens.at(-1)?.text === ';') tokens.pop();
        if (!tokens.length || tokens.length > 1500 || !/^(?:select|with)$/i.test(tokens[0].text)) return null;
        const parts: string[] = [];
        for (const token of tokens) {
            const part = sanitizedToken(token, parts);
            if (!part) return null;
            parts.push(part);
        }
        const sql = parts
            .join(' ')
            .replace(/ *\. */g, '.')
            .replace(/ ,/g, ',')
            .replace(/\( /g, '(')
            .replace(/ \)/g, ')');
        if (!/\bfrom\b/i.test(sql) || /\b(?:information_schema|pg_catalog|pg_\w+|system|sqlite_master|sqlite_schema|sys)\b/i.test(sql)) return null;
        if (!/\b(?:where|group by|having|join|sum|avg|min|max|count|case|with)\b/i.test(sql)) return null;
        const statement = Buffer.from(source).subarray(tokens[0].start).toString('utf8');
        await validateRefreshQuery(statement);
        return { sql, statement };
    } catch {
        // Neither parser errors nor the original SQL belong in an action error or a trace.
        return null;
    }
}

function rank(sample: MemorySample) {
    return Math.min(sample.occurrences, 10) + (/\bjoin\b/i.test(sample.sql) ? 3 : 0) + (/\b(?:count|sum|avg|group by|case)\b/i.test(sample.sql) ? 3 : 0);
}

export async function collectSamples(rows: AsyncIterable<MemoryHistoryRow> | MemoryHistoryRow[], dialect: string) {
    const grouped = new Map<string, MemorySample>();
    let total = 0;
    for await (const row of rows) {
        const query = await analyze(row, dialect);
        if (!query) continue;
        const key = JSON.stringify([dialect, row.database, query.sql]);
        const sample = grouped.get(key);
        if (sample) sample.occurrences++;
        else grouped.set(key, { database: row.database, sql: query.sql, occurrences: 1 });
        total++;
    }
    return { total, samples: Array.from(grouped.values()).sort((a, b) => rank(b) - rank(a)) };
}

function name(node?: Node) {
    return node && 'String' in node ? node.String.sval : undefined;
}

// Only direct conjuncts on a single unambiguous table can become standalone reminders.
// OR, NOT, nested queries, joins and arbitrary literals cannot imply a reusable rule.
async function conditions(row: MemoryHistoryRow, dialect: string) {
    const query = await analyze(row, dialect);
    if (!query) return [];
    const node = (await parsePostgresSql(query.statement)).stmts?.[0]?.stmt;
    if (!node || !('SelectStmt' in node)) return [];
    const { whereClause, fromClause, withClause } = node.SelectStmt;
    if (!whereClause || withClause || fromClause?.length !== 1 || !('RangeVar' in fromClause[0])) return [];
    const { relname, schemaname, alias } = fromClause[0].RangeVar;
    if (!relname || alias?.colnames) return [];
    const table = [schemaname, relname].filter(Boolean).join('.');
    const predicates = 'BoolExpr' in whereClause && whereClause.BoolExpr.boolop === 'AND_EXPR' ? (whereClause.BoolExpr.args ?? []) : [whereClause];
    return predicates.flatMap(predicate => {
        if (!('A_Expr' in predicate)) return [];
        const { name: op, lexpr, rexpr } = predicate.A_Expr;
        if (name(op?.[0]) !== '=' || !lexpr || !('ColumnRef' in lexpr) || !rexpr || !('A_Const' in rexpr)) return [];
        const fields = lexpr.ColumnRef.fields?.map(name) ?? [];
        const column = fields.at(-1);
        if (!column || fields.length > 2 || (fields.length === 2 && fields[0] !== (alias?.aliasname ?? relname)) || /(?:^|_)(?:id|date|time|at)$/i.test(column)) return [];
        const { boolval, ival, sval } = rexpr.A_Const;
        const literal = boolval ? String(Boolean(boolval.boolval)) : ival ? String(ival.ival ?? 0) : sval ? "'" + sval.sval + "'" : '';
        const value = safeValue(column, literal);
        return value ? ['`' + table + '.' + column + ' = ' + value + '`'] : [];
    });
}

export async function repeatedCondition(rows: MemoryHistoryRow[], current: MemoryHistoryRow, dialect: string): Promise<string | null> {
    const candidates = new Map((await conditions(current, dialect)).map(value => [value, new Set([current.sessionId])]));
    if (!candidates.size) return null;
    for (const row of rows) {
        const elapsed = current.createdAt.getTime() - row.createdAt.getTime();
        if (row.sessionId === current.sessionId || row.database !== current.database || elapsed < 0 || elapsed > 7 * 86400_000) continue;
        for (const rule of await conditions(row, dialect)) {
            const sessions = candidates.get(rule);
            if (sessions && sessions.add(row.sessionId).size >= 3) return rule;
        }
    }
    return null;
}
