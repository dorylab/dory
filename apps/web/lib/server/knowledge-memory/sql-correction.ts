import type { DBService } from '@dory/database';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { selectedKnowledgeId } from '../knowledge-selection';
import { isMysqlFamilyConnectionType, isPostgresFamilyConnectionType } from '@dory/drivers/types';
import { translate } from '@dory/i18n/translate';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import type { Node } from 'libpg-query';

import { knowledgeTarget, targetKey } from '@/lib/knowledge-target';
import { parsePostgresSql } from '@/lib/server/sql-splitter';
import { memoryFeatures } from './features';
import { createRelationResolver, preserveIdentifiers } from './targets';
import { safeValue } from './samples';
import { claimObjectSuggestion, ruleKey } from './suggestions';

type Owner = { organizationId: string; userId: string };
type Source = { connectionId: string; database: string | null; schema?: string | null; dialect: string };
type Correction = { target: KnowledgeTarget } & (
    | { kind: 'distinct'; expression: string; column: string }
    | { kind: 'grain'; expression: string }
    | { kind: 'filter'; condition: string }
);

const safeName = (s?: string | null): s is string =>
    !!s && /^[\p{L}_][\p{L}\p{N}_]{0,62}$/u.test(s) && !/(?:password|passwd|credential|private_?key|api_?key|secret|token|authorization|bearer|\d{8,})/i.test(s);
const name = (node?: Node) => (node && 'String' in node ? node.String.sval : undefined);
const structure = (node: unknown) => JSON.stringify(node, (key, value) => (key === 'location' ? undefined : value));

function column(node?: Node) {
    if (!node || !('ColumnRef' in node)) return;
    const fields = node.ColumnRef.fields;
    if (!fields?.length || fields.length > 2 || !fields.every(f => safeName(name(f)))) return;
    return name(fields.at(-1));
}

function call(node?: Node) {
    if (!node || !('FuncCall' in node)) return;
    const func = node.FuncCall;
    if (func.funcname?.length !== 1 || func.over || func.agg_filter || func.agg_order || func.agg_within_group || func.func_variadic) return;
    return { fn: name(func.funcname[0]), args: func.args ?? [], distinct: !!func.agg_distinct, star: !!func.agg_star };
}

function count(node: Node | undefined, clickhouse: boolean) {
    const func = call(node);
    if (!func) return;
    const { fn, args, distinct, star } = func;
    if (fn === 'count' && (star || (clickhouse && !args.length) || (args.length === 1 && 'A_Const' in args[0] && args[0].A_Const.ival?.ival === 1))) return { key: null };
    const key = column(args[0]);
    if (!key || args.length !== 1) return;
    if (fn === 'count') return distinct ? { key, expression: 'COUNT(DISTINCT ' + key + ')' } : { key: null };
    if (clickhouse && (fn === 'uniqexact' || fn === 'countdistinct')) return { key, expression: (fn === 'uniqexact' ? 'uniqExact(' : 'countDistinct(') + key + ')' };
}

const periods = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
function grain(node: Node | undefined, clickhouse: boolean) {
    const func = call(node);
    if (!func) return;
    const { fn, args } = func;
    const key = column(args.at(-1));
    if (!key) return;
    if (fn === 'date_trunc' && args.length === 2 && 'A_Const' in args[0]) {
        const unit = args[0].A_Const.sval?.sval?.toLowerCase();
        if (unit && periods.includes(unit)) return { key, unit, expression: "date_trunc('" + unit + "', " + key + ')' };
    }
    if (!clickhouse || args.length !== 1) return;
    const unit = periods.find(p => fn === 'tostartof' + p);
    if (unit) return { key, unit, expression: 'toStartOf' + unit[0].toUpperCase() + unit.slice(1) + '(' + key + ')' };
    if (fn === 'todate') return { key, unit: 'day', expression: 'toDate(' + key + ')' };
}

function filter(node: Node) {
    if (!('A_Expr' in node)) return;
    const { lexpr, rexpr, name: op } = node.A_Expr;
    const field = column(lexpr);
    if (!field || /(?:^|_)(?:id|date|time|at)$/i.test(field) || name(op?.[0]) !== '=' || !rexpr || !('A_Const' in rexpr)) return;
    const { boolval, ival, sval } = rexpr.A_Const;
    const value = safeValue(field, boolval ? String(!!boolval.boolval) : ival ? String(ival.ival ?? 0) : sval ? "'" + sval.sval + "'" : '');
    if (value) return field + ' = ' + value;
}

function conditions(node?: Node) {
    if (!node) return [];
    if ('BoolExpr' in node && node.BoolExpr.boolop === 'AND_EXPR') return node.BoolExpr.args ?? [];
    return [node];
}

// Parse only an unambiguous, single-table SELECT. Source SQL, arbitrary literals,
// user aliases and parser diagnostics must never become the text of a suggestion.
async function shape(sql: string, source: Source) {
    if (!sql || sql.length > 16000 || /[\\\0$]|\/\*[!+]/.test(sql)) return;
    const { dialect, connectionId } = source;
    const postgres = isPostgresFamilyConnectionType(dialect);
    const namedDatabase = isMysqlFamilyConnectionType(dialect) || dialect === 'clickhouse';
    if (!postgres && !namedDatabase && !['sqlite', 'duckdb', 'cloudflare-d1'].includes(dialect)) return;
    if (!postgres) {
        if (/#|--\S/.test(sql)) return;
        sql = sql.replace(/`([a-z_][a-z_0-9]*)`/gi, '"$1"');
        if (/[A-Z]/.test(sql)) sql = await preserveIdentifiers(sql);
    }
    const { stmts } = await parsePostgresSql(sql);
    const stmt = stmts?.[0]?.stmt;
    if (stmts?.length !== 1 || !stmt || !('SelectStmt' in stmt)) return;
    const q = stmt.SelectStmt;
    if (
        q.fromClause?.length !== 1 ||
        !('RangeVar' in q.fromClause[0]) ||
        q.withClause ||
        q.intoClause ||
        q.lockingClause ||
        q.havingClause ||
        q.distinctClause ||
        q.windowClause ||
        !q.targetList?.length ||
        structure(q).includes('"SubLink":')
    )
        return;
    const relation = q.fromClause[0].RangeVar;
    const table = relation.relname;
    const database = namedDatabase ? (relation.schemaname ?? source.database) : source.database;
    const schema = namedDatabase ? null : (relation.schemaname ?? source.schema ?? null);
    if (relation.catalogname || relation.alias?.colnames || !safeName(database) || !safeName(table) || (schema && !safeName(schema))) return;
    if (/^(?:information_schema|pg_catalog|system|sqlite_master|sys)$/i.test(schema ?? database) || /^(?:pg_|sqlite_)/i.test(table)) return;
    const target = knowledgeTarget({ connectionId, database, schema, table }, postgres ? 'postgres' : dialect);
    const projections = q.targetList.map(t => ('ResTarget' in t ? t.ResTarget.val : undefined));
    function groupsBy(index: number) {
        if (q.groupClause?.length !== 1) return false;
        const [group] = q.groupClause;
        if ('A_Const' in group) return group.A_Const.ival?.ival === index + 1;
        const projection = q.targetList?.[index];
        if (projection && 'ResTarget' in projection && projection.ResTarget.name && 'ColumnRef' in group && group.ColumnRef.fields?.length === 1) {
            return name(group.ColumnRef.fields[0]) === projection.ResTarget.name;
        }
        return structure(group) === structure(projections[index]);
    }
    return { target, projections, groups: q.groupClause ?? [], groupsBy, conditions: conditions(q.whereClause) };
}

// Only a direct count on the confirmed relation is comparable. A count over
// a subquery or a separate aggregate may already use a different grain.
export async function conflictsWithDistinctCount(source: Source, sql: string, key: string) {
    const query = await shape(sql, source).catch(() => undefined);
    if (!query || query.projections.length !== 1 || query.groups.length) return false;
    const metric = count(query.projections[0], source.dialect === 'clickhouse');
    return !!metric && metric.key?.toLowerCase() !== key.toLowerCase();
}

export async function detectSqlCorrection(source: Source, before: string, after: string): Promise<Correction | null> {
    if (before.trim() === after.trim()) return null;
    try {
        const a = await shape(before, source),
            b = await shape(after, source);
        if (!a || !b || targetKey(a.target) !== targetKey(b.target) || a.projections.length !== b.projections.length) return null;
        const target = b.target;
        const changed = b.projections.flatMap((value, index) => (structure(a.projections[index]) !== structure(value) ? [index] : []));
        const sameGroup = structure(a.groups) === structure(b.groups);
        if (!changed.length && sameGroup && b.conditions.length === a.conditions.length + 1) {
            const added = b.conditions.filter(item => !a.conditions.some(old => structure(old) === structure(item)));
            if (added.length !== 1 || !a.conditions.every(old => b.conditions.some(item => structure(old) === structure(item)))) return null;
            const condition = filter(added[0]);
            return condition ? { target, kind: 'filter', condition } : null;
        }
        if (changed.length !== 1 || structure(a.conditions) !== structure(b.conditions)) return null;
        const index = changed[0],
            clickhouse = source.dialect === 'clickhouse';
        const prev = a.projections[index],
            next = b.projections[index];
        const oldCount = count(prev, clickhouse),
            newCount = count(next, clickhouse);
        if (sameGroup && oldCount && newCount?.key && newCount.expression && oldCount.key !== newCount.key) {
            return { target, kind: 'distinct', expression: newCount.expression, column: newCount.key };
        }
        const oldGrain = grain(prev, clickhouse),
            newGrain = grain(next, clickhouse);
        if (oldGrain && newGrain && oldGrain.key === newGrain.key && oldGrain.unit !== newGrain.unit && a.groupsBy(index) && b.groupsBy(index)) {
            return { target, kind: 'grain', expression: newGrain.expression };
        }
    } catch {
        // The driver may support syntax outside this conservative grammar.
    }
    return null;
}

export async function isSqlMemoryCorrection(db: DBService, owner: Owner, evidence: SqlHandoffEvidence): Promise<boolean> {
    if (!memoryFeatures.sql || evidence.source !== 'work' || evidence.items.length !== 1) return false;
    const { original, result } = evidence.items[0];
    const { connectionId, database } = original;
    if (result.connectionId !== connectionId || result.database !== database || result.setIndex !== 0) return false;
    const session = await db.resultSets.getQuerySession({ ...owner, sessionId: result.sessionId });
    if (session?.status !== 'success' || session.resultSetCount !== 1) return false;
    const dialect = (await db.connections.getById(owner.organizationId, connectionId))?.connection.type;
    return !!dialect && !!(await detectSqlCorrection({ connectionId, database, dialect }, original.sql, result.sql));
}

export async function suggestSqlCorrection(
    db: DBService,
    owner: Owner,
    correction: Correction,
    locale: string | null | undefined,
    scope?: AnalysisScope,
    allowed?: string[] | null,
    sourceKey?: string,
) {
    const { target } = correction;
    if (
        (allowed && !allowed.includes(target.connectionId)) ||
        (scope && !scope.connectionIds.includes(target.connectionId)) ||
        scope?.knowledgeMode === 'none' ||
        !isAnalysisDatabaseAllowed(scope, target.connectionId, target.database)
    )
        return null;
    const selected = selectedKnowledgeId(scope);
    if (selected) {
        const models = await db.knowledge.listModels({ organizationId: owner.organizationId, connectionId: target.connectionId, knowledgeModelIds: [selected], forAnalysis: true });
        if (
            !models.some(
                m => m.id === selected && m.dataSources.some(s => s.connectionId === target.connectionId) && m.dataSources.every(s => !allowed || allowed.includes(s.connectionId)),
            )
        )
            return null;
    }
    const dialect = (await db.connections.getById(owner.organizationId, target.connectionId))?.connection.type;
    const resolved = dialect && (await createRelationResolver(owner)(target, dialect));
    if (!resolved) return null;
    const lang = normalizeLocale(locale);
    const text =
        correction.kind === 'distinct'
            ? translate(lang, 'Memory.sqlDistinct', { expression: correction.expression, column: correction.column })
            : correction.kind === 'grain'
              ? translate(lang, 'Memory.sqlGrain', { expression: correction.expression })
              : translate(lang, 'Memory.sqlFilter', { condition: correction.condition });
    if (!sourceKey) return claimObjectSuggestion(db, { ...owner, connectionId: target.connectionId }, resolved, text, selected, 'sql');
    if (!memoryFeatures.candidates) return null;
    // A changed metric, business filter or aggregation grain is local to its
    // knowledge base. An absent selection must not widen that definition.
    const saved = await db.knowledge.candidates.capture({
        ...owner,
        connectionId: target.connectionId,
        target: resolved,
        text,
        knowledgeModelId: selected ?? null,
        sourceKey,
        origin: 'sql',
        kind: 'business',
        impact: 'result',
    });
    if (saved.status !== 'pending') return null;
    return {
        key: ruleKey(text),
        text: saved.text,
        sourceKey,
        candidateId: saved.id,
        connectionId: target.connectionId,
        target: resolved,
        knowledgeModelId: selected,
        origin: 'sql' as const,
        revision: null,
    };
}
