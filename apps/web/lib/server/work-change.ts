import { workWriteOperation } from '@dory/drivers/work-writes';
import { z } from 'zod';

type Operation = z.infer<typeof workWriteOperation>;
type Cell = { column: string; value: unknown };

// A counted insert may follow one requested CREATE, but never an unrelated write.
export function matchesCountedInsert(operations: Operation[], expected: number, text: string) {
    const create = operations[0]?.kind === 'createTable' ? operations[0] : undefined;
    if (
        create &&
        (!/(?:创建|新建|建)\s*(?:一?张)?(?:新(?:的)?)?\s*(?:[`"\w.]+\s*)?表|\bcreate\s+(?:a\s+)?(?:new\s+)?table\b/i.test(text) ||
            /(?:不要|禁止|无需|不允许)\s*(?:创建|新建|建)|\b(?:do not|don't|never)\s+create\b/i.test(text))
    )
        return false;
    let count = 0;
    for (const op of create ? operations.slice(1) : operations) {
        if (op.kind !== 'insert' || (create && (op.table !== create.table || op.schema !== create.schema))) return false;
        count += op.rows.length;
    }
    return count > 0 && count === expected;
}

// Restrict tool choice only for a single explicit command. The model must still
// produce a valid operation that independently matches the user's exact operands.
export function directWorkChange(text: string) {
    const command = text
        .trim()
        .replace(/^(?:请|麻烦)?(?:帮我)?\s*/, '')
        .replace(/[。！!]$/, '')
        .trim();
    if (/[?？;；\n]|不要|不执行|禁止|是否|如何|如果|假如|示例|举例|能否|可以|只|先|再|然后|同时|并|以及|或者|\b(?:sql|or|and)\b/i.test(command)) return null;
    const match = /^(往|向|给|在|把|将|删除|新建|创建|修改|更新)\s*[`"]?([a-z_]\w*)[`"]?\s*表(?!格)(.*)$/i.exec(command);
    if (!match) return null;
    const [, verb, table, tail] = match;
    if (/删除列|删除字段|删除索引|主键|外键|唯一|非空|默认值|自增|不为空|\b(?:unique|primary|default|auto_increment|not null)\b/i.test(tail)) return null;

    const pairs = [...tail.matchAll(/([a-z_]\w*)\s*(?:为|等于|=)\s*(['"]?)([a-z0-9_@.+-]+)\2/gi)];
    const assignment = /([a-z_]\w*)\s*(?:改成|改为|修改为|设为|更新为)\s*(['"]?)([\w@.+-]+)\2$/i.exec(tail);
    const definitions = [
        ...tail.matchAll(/\b([a-z_]\w*)\s*(?:列|字段)?[，,\s]*(?:类型为|类型是|为)?\s*\b(int(?:eger)?|varchar|text|bigint|date|timestamp|boolean)\b(?:\s*\(\s*(\d+)\s*\))?/gi),
    ];
    const names = tail.match(/[a-zA-Z_]\w*/g) ?? [];
    const widths = [...tail.matchAll(/varchar\s*\(\s*(\d+)\s*\)/gi)];
    let kind: Operation['kind'];
    if (/^(往|向|在|给)$/.test(verb) && /(?:插入|新增|添加)\s*(?:一|1)\s*(?:条|行)/.test(tail) && pairs.length) kind = 'insert';
    else if (verb === '删除' && pairs.length === 1 && /^\s*(?:里|中|里面)?\s*\w+\s*(?:为|等于|=)\s*['"]?[\w@.+-]+['"]?\s*(?:的)?(?:记录|数据|行)\s*$/.test(tail)) kind = 'delete';
    else if (/^(把|将|更新|修改)$/.test(verb) && pairs.length === 1 && assignment && !/且|和|排除|除外|大于|小于|[<>]/.test(tail)) kind = 'update';
    else if (/^(创建|新建)$/.test(verb) && definitions.length) kind = 'createTable';
    else if (/索引/.test(tail) && /(?:重命名|改名)/.test(tail) && names.length === 2) kind = 'renameIndex';
    else if (/(?:创建|新增|添加|建立).*索引/.test(tail) && names.length === 2) kind = 'createIndex';
    else if (/(?:列|字段)/.test(tail) && /(?:重命名|改名)/.test(tail) && names.length === 2) kind = 'renameColumn';
    else if (widths.length && /(?:扩长|扩展|扩大|扩容|增大|改为|加长)/.test(tail)) kind = 'widenColumn';
    else if (/(?:新增|添加|增加).*(?:列|字段)/.test(tail) && definitions.length === 1) kind = 'addColumn';
    else return null;
    const schema = workWriteOperation.options.find(option => option.shape.kind.value === kind);
    if (!schema) return null;

    const sameCell = (cell: Cell, source: RegExpMatchArray) =>
        cell.column === source[1] && cell.value !== null && String(cell.value) === source[3] && (!source[2] || typeof cell.value === 'string');
    const sameColumn = (column: { name: string; type: string; length?: number }, i: number) => {
        const [, name, type, length] = definitions[i];
        return column.name === name && column.type === (/^int$/i.test(type) ? 'integer' : type.toLowerCase()) && column.length === (length ? Number(length) : undefined);
    };
    function matches(op: Operation, defaultSchema: string) {
        if (op.kind !== kind || op.table !== table || (op.schema !== undefined && op.schema !== defaultSchema)) return false;
        switch (op.kind) {
            case 'insert':
                return op.rows.length === 1 && op.columns.length === pairs.length && op.columns.every((column, i) => sameCell({ column, value: op.rows[0][i] }, pairs[i]));
            case 'delete':
                return op.where.length === 1 && sameCell(op.where[0], pairs[0]);
            case 'update':
                return op.where.length === 1 && sameCell(op.where[0], pairs[0]) && op.set.length === 1 && !!assignment && sameCell(op.set[0], assignment);
            case 'createTable':
                return op.columns.length === definitions.length && op.columns.every(sameColumn);
            case 'addColumn':
                return sameColumn(op.column, 0);
            case 'renameIndex':
                return op.index === names[0] && op.to === names[1];
            case 'renameColumn':
                return op.column === names[0] && op.to === names[1];
            case 'widenColumn':
                return op.column === names[0] && op.length === Number(widths.at(-1)?.[1]);
            case 'createIndex':
                return op.index === names[1] && op.columns.length === 1 && op.columns[0] === names[0];
        }
    }
    // Some providers serialize an omitted optional schema as an empty string.
    // Only normalize absence on this single, server-bound destination.
    const { schema: _targetSchema, ...shape } = schema.shape;
    const inputSchema = z.preprocess(
        input => {
            if (input && typeof input === 'object' && 'schema' in input && (input.schema === '' || input.schema === null)) {
                const { schema: _schema, ...rest } = input;
                return rest;
            }
            return input;
        },
        z.strictObject(shape),
    );
    return { table, kind, schema: inputSchema, matches };
}
