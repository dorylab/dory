import { MySQL } from 'dt-sql-parser/dist/parser/mysql';
import { MySqlParser } from 'dt-sql-parser/dist/lib/mysql/MySqlParser';
import type { QueryPlanTable } from '@dory/drivers/types';

// Deliberately exclude stored/UDF calls and built-ins that can access files, mutate session state, or wait.
const allowedFunctions = new Set(
    'ABS AVG CAST CEIL CEILING CHAR_LENGTH COALESCE CONCAT CONCAT_WS CONVERT COUNT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATE DATE_ADD DATE_FORMAT DATE_SUB DATEDIFF EXTRACT FLOOR GREATEST GROUP_CONCAT IF IFNULL JSON_EXTRACT JSON_LENGTH JSON_UNQUOTE LEAST LEFT LENGTH LOWER LPAD LTRIM MAX MIN MOD NOW NULLIF REPLACE RIGHT ROUND ROW_NUMBER RANK DENSE_RANK LAG LEAD RTRIM SUBSTR SUBSTRING SUM TIMESTAMPDIFF TRIM UPPER YEAR MONTH DAY'.split(
        ' ',
    ),
);

export class ExplainInputError extends Error {
    constructor(readonly reason: 'InvalidSql' | 'SelectOne' | 'UnsafeSql') {
        super(reason);
    }
}

function identifier(value: string): string {
    if (/^`(?:[^`]|``)+`$/u.test(value)) return value.slice(1, -1).replaceAll('``', '`');
    if (/^[\p{L}\p{N}_$]+$/u.test(value)) return value;
    throw new ExplainInputError('UnsafeSql');
}

export function prepareMySqlExplain(input: string, cursor?: number): { sql: string; tables: QueryPlanTable[] } {
    if (!input.trim()) throw new ExplainInputError('SelectOne');
    // These constructs can change interpretation between the parser and the server.
    if (/\/\*[!+]|[\\\u0000]/u.test(input)) throw new ExplainInputError('UnsafeSql');
    const parser = new MySQL();
    if (parser.validate(input).length) throw new ExplainInputError('InvalidSql');
    const statements = parser.parse(input).singleStatement();
    const candidates = statements.flatMap(statement => {
        const command = statement.sqlStatement();
        return command?.start && command.stop ? [{ command, start: command.start.start, end: command.stop.stop + 1 }] : [];
    });
    if (!candidates.length || (cursor === undefined && candidates.length !== 1)) throw new ExplainInputError('SelectOne');
    const characters = Array.from(input);
    const offset = cursor === undefined ? 0 : Array.from(input.slice(0, cursor)).length;
    const chosen = candidates.length === 1
        ? candidates[0]
        : [...candidates].reverse().find(item => item.start <= offset && offset <= item.end + (characters[item.end] === ';' ? 1 : 0));
    if (!chosen) throw new ExplainInputError('SelectOne');
    const sql = characters.slice(chosen.start, chosen.end).join('');
    const root = chosen.command.dmlStatement();
    if (!/^(?:SELECT|WITH)\b/i.test(sql) || !(root?.selectStatement() || root?.setOperations())) throw new ExplainInputError('UnsafeSql');

    const refs: QueryPlanTable[] = [];
    let selectCount = 0;
    type Node = NonNullable<ReturnType<typeof root.getChild>>;
    const pending: { node: Node; ctes: ReadonlySet<string> }[] = [{ node: root, ctes: new Set() }];
    while (pending.length) {
        const { node, ctes } = pending.pop()!;
        const rule = 'ruleIndex' in node ? MySqlParser.ruleNames[node.ruleIndex as number] : undefined;
        if (rule === 'selectStatement') selectCount++;
        if (rule && /^(?:intoClause|lockClause|mysqlVariable|tableStatement|valuesStatement|jsonTable|withStatement)$/.test(rule)) throw new ExplainInputError('UnsafeSql');
        if (rule === 'dmlStatement' && !/^(?:SELECT|WITH|\()/i.test(node.getText())) throw new ExplainInputError('UnsafeSql');
        if (rule === 'functionCall') {
            const name = node
                .getText()
                .match(/^([A-Z_]+)(?:\(|$)/i)?.[1]
                ?.toUpperCase();
            if (!name || !allowedFunctions.has(name)) throw new ExplainInputError('UnsafeSql');
            if ('start' in node && node.start && typeof node.start === 'object' && 'start' in node.start && typeof node.start.start === 'number') {
                if (node.getText().includes('(') && characters[node.start.start + name.length] !== '(') throw new ExplainInputError('UnsafeSql');
            }
        }
        if (rule === 'setOperations') {
            const operation = node as NonNullable<ReturnType<typeof root.setOperations>>;
            const withClause = operation.withClause();
            if (withClause) {
                if (withClause.KW_RECURSIVE()) throw new ExplainInputError('UnsafeSql');
                const names = new Set(ctes);
                for (let cte = withClause.commonTableExpressions(); cte; ) {
                    pending.push({ node: cte.dmlStatement(), ctes: new Set(names) });
                    names.add(identifier(cte.uid(0)!.getText()));
                    const next = cte.commonTableExpressions();
                    if (!next) break;
                    cte = next;
                }
                for (let i = 0; i < node.getChildCount(); i++) {
                    const child = node.getChild(i);
                    if (child && child !== withClause) pending.push({ node: child, ctes: names });
                }
                continue;
            }
        }
        if (rule === 'tableName') {
            const match = node.getText().match(/^(`(?:[^`]|``)+`|[\p{L}\p{N}_$]+)(?:\.(`(?:[^`]|``)+`|[\p{L}\p{N}_$]+))?$/u);
            if (!match) throw new ExplainInputError('UnsafeSql');
            const table = identifier(match[2] ?? match[1]);
            if (match[2] || !ctes.has(table)) refs.push(match[2] ? { database: identifier(match[1]), table } : { table });
        }
        const count = node.getChildCount();
        if (!count && /^(?:@|:=|\?)/.test(node.getText())) throw new ExplainInputError('UnsafeSql');
        for (let i = 0; i < count; i++) {
            const child = node.getChild(i);
            if (child) pending.push({ node: child, ctes });
        }
    }
    if (!selectCount || refs.length > 64) throw new ExplainInputError('UnsafeSql');
    return { sql, tables: [...new Map(refs.map(ref => [JSON.stringify([ref.database, ref.table]), ref])).values()] };
}
