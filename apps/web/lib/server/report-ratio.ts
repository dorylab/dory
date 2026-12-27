import type { Node } from 'libpg-query';

import { parsePostgresSql } from './sql-splitter';

function nameOf(node?: Node) {
    return node && 'String' in node ? node.String.sval?.toLowerCase() : undefined;
}

// Only simple expressions which can stay integral under SQLite arithmetic.
// A decimal operand, explicit cast or unknown function leaves this check.
function integral(node?: Node): boolean {
    if (!node) return false;
    if ('ColumnRef' in node) return true;
    if ('A_Const' in node) return Boolean(node.A_Const.ival);
    if ('FuncCall' in node) {
        const fn = nameOf(node.FuncCall.funcname?.[0]);
        return fn === 'count' || (fn === 'sum' && integral(node.FuncCall.args?.[0]));
    }
    if (!('A_Expr' in node)) return false;
    const { kind, name, lexpr, rexpr } = node.A_Expr;
    if (kind === 'AEXPR_NULLIF') return integral(lexpr);
    return ['+', '-', '*'].includes(nameOf(name?.[0]) ?? '') && integral(lexpr) && integral(rexpr);
}

function riskyDivision(node?: Node): boolean {
    if (!node) return false;
    if ('FuncCall' in node) return node.FuncCall.args?.some(riskyDivision) ?? false;
    if ('TypeCast' in node) return riskyDivision(node.TypeCast.arg);
    if (!('A_Expr' in node)) return false;
    const { name, lexpr, rexpr } = node.A_Expr;
    if (nameOf(name?.[0]) === '/' && integral(lexpr) && integral(rexpr)) return true;
    return riskyDivision(lexpr) || riskyDivision(rexpr);
}

// Follow units only through known wrappers and the numerator. A money
// amount divided by orders is still in cents unless explicitly converted.
function unconvertedCents(node?: Node): boolean {
    if (!node) return false;
    if ('ColumnRef' in node) return /(?:^|_)cents$/.test(nameOf(node.ColumnRef.fields?.at(-1)) ?? '');
    if ('TypeCast' in node) return unconvertedCents(node.TypeCast.arg);
    if ('FuncCall' in node && ['round', 'sum', 'avg'].includes(nameOf(node.FuncCall.funcname?.[0]) ?? '')) return unconvertedCents(node.FuncCall.args?.[0]);
    if (!('A_Expr' in node)) return false;
    const { name, lexpr, rexpr } = node.A_Expr;
    const op = nameOf(name?.[0]);
    if (op === '/') return !isHundred(rexpr) && unconvertedCents(lexpr);
    if (op === '*') return (isOne(lexpr) && unconvertedCents(rexpr)) || (isOne(rexpr) && unconvertedCents(lexpr));
    return false;
}

function isOne(node?: Node) {
    return !!node && 'A_Const' in node && Number(node.A_Const.ival?.ival ?? node.A_Const.fval?.fval) === 1;
}

/** A model can correct an ambiguous ratio without rewriting user SQL or executing a second query. */
export async function reportRatioRisk(sql: string) {
    if (sql.length > 100_000 || !sql.includes('/')) return false;
    try {
        const parsed = await parsePostgresSql(sql);
        return (
            parsed.stmts?.some(({ stmt }) => {
                if (!stmt || !('SelectStmt' in stmt)) return false;
                return stmt.SelectStmt.targetList?.some(field => {
                    if (!('ResTarget' in field)) return false;
                    const { name, val } = field.ResTarget;
                    if (name && /(?:avg_order_value|average_order_value|aov|客单价)/i.test(name) && !/cents|分$/i.test(name) && unconvertedCents(val)) return true;
                    return !!name && /(?:margin|pct|percent|ratio|_rate|^rate|average|^avg|per_order|aov|毛利率|占比|客单价|百分比)/i.test(name) && riskyDivision(val);
                });
            }) ?? false
        );
    } catch {
        // SQLite-specific syntax is left to the existing driver and read-only checks.
        return false;
    }
}

// Verify the actual projection, not the magnitude of a result. Even a fraction
// larger than one can be correct, e.g. year-over-year growth.
function multipliedByHundred(node?: Node): boolean {
    if (!node) return false;
    if ('TypeCast' in node) return multipliedByHundred(node.TypeCast.arg);
    if ('FuncCall' in node && nameOf(node.FuncCall.funcname?.[0]) === 'round') return multipliedByHundred(node.FuncCall.args?.[0]);
    if (!('A_Expr' in node)) return false;
    const { name, lexpr, rexpr } = node.A_Expr;
    const op = nameOf(name?.[0]);
    if (op === '/') return multipliedByHundred(lexpr) && !isHundred(rexpr);
    return op === '*' && (isHundred(lexpr) || isHundred(rexpr));
}

function isHundred(node?: Node) {
    return !!node && 'A_Const' in node && Number(node.A_Const.ival?.ival ?? node.A_Const.fval?.fval) === 100;
}

export async function scaledPercentColumns(sql: string) {
    const columns = new Set<string>();
    if (sql.length > 100_000 || !sql.includes('100')) return columns;
    try {
        const parsed = await parsePostgresSql(sql);
        if (parsed.stmts?.length !== 1) return columns;
        const stmt = parsed.stmts[0].stmt;
        if (stmt && 'SelectStmt' in stmt) {
            for (const field of stmt.SelectStmt.targetList ?? []) {
                if (!('ResTarget' in field)) continue;
                const { name, val } = field.ResTarget;
                if (name && /pct|percent|百分比/i.test(name) && multipliedByHundred(val)) columns.add(name.toLowerCase());
            }
        }
    } catch {
        // Opaque and dialect-specific expressions still require an explicit scale.
    }
    return columns;
}
