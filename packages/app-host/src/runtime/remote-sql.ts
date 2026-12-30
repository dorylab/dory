import { analyticRead, type AnalyticDialect, type AppFeatures, type remoteSqlParams } from '@getdory/app-protocol';
import type { z } from 'zod';

// A shared database credential may have more privileges than the Dory reader.
// Authorize a complete SELECT grammar. Sending the unmatched remainder or
// accepting arbitrary function calls would delegate those privileges.
export function readStatement(sql: string, dialect?: AnalyticDialect): boolean {
    if (dialect) return analyticRead(sql, dialect);
    const lex = /\s+|"(?:[^"\\\x00-\x1f]|"")*"|'(?:[^'\\\x00-\x1f]|'')*'|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?|<>|!=|<=|>=|[.,;()*<>=]/gy;
    const tokens: string[] = [];
    while (lex.lastIndex < sql.length) {
        const token = lex.exec(sql)?.[0];
        if (!token) return false;
        if (token.trim()) tokens.push(token);
    }
    let index = 0;
    function take(...values: string[]) {
        if (!values.includes(tokens[index]?.toUpperCase())) return false;
        index++;
        return true;
    }
    function match(pattern: RegExp) {
        if (index === tokens.length || !pattern.test(tokens[index])) return false;
        index++;
        return true;
    }
    const identifier = () => match(/^(?:"|[A-Za-z_])/);
    const name = () => identifier() && (!take('.') || identifier()) && (!take('.') || identifier());
    const literal = () => match(/^(?:'|\d)/) || take('NULL', 'TRUE', 'FALSE');
    const end = () => {
        take(';');
        return index === tokens.length;
    };
    if (take('SHOW')) return take('TABLES', 'DATABASES') && end();
    if (take('DESCRIBE', 'DESC')) {
        take('TABLE');
        return name() && end();
    }
    if (!take('SELECT')) return false;
    function column() {
        if (take('COUNT', 'SUM', 'AVG', 'MIN', 'MAX')) return take('(') && (take('*') || name()) && take(')');
        return take('*') || literal() || name();
    }
    do {
        if (!column() || (take('AS') && !identifier())) return false;
    } while (take(','));
    if (take('FROM') && !name()) return false;
    if (take('WHERE')) {
        do {
            if (!name() || !take('=', '<>', '!=', '<=', '>=', '<', '>') || !literal()) return false;
        } while (take('AND', 'OR'));
    }
    if (take('GROUP')) {
        if (!take('BY')) return false;
        do {
            if (!name()) return false;
        } while (take(','));
    }
    if (take('ORDER')) {
        if (!take('BY')) return false;
        do {
            if (!name()) return false;
            take('ASC', 'DESC');
        } while (take(','));
    }
    if (take('LIMIT') && !match(/^\d+$/)) return false;
    if (take('OFFSET') && !match(/^\d+$/)) return false;
    return end();
}

export function remoteSqlRequest(features: AppFeatures, params: z.output<typeof remoteSqlParams>, requireRead = false, dialect?: AnalyticDialect) {
    const readOnly = readStatement(params.sql, dialect);
    if (!readOnly && (requireRead || !features.capabilities.includes('sql.write'))) throw Error('SQL_READ_ONLY');
    return { ...params, readOnly };
}
