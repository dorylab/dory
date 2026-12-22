import { TableComparisonError, type TableComparisonKeyKind, type TableComparisonSnapshot, type TableComparisonValue } from '@dory/drivers/types';

import { MAX_DETAILS, type DataComparePlan, type DataCompareResult } from './schema';

export function planComparison(source: TableComparisonSnapshot, target: TableComparisonSnapshot): DataComparePlan {
    const sourceColumns = new Map(source.columns.map(column => [column.name, column]));
    const targetColumns = new Map(target.columns.map(column => [column.name, column]));
    if (
        !source.primaryKey.length ||
        source.primaryKey.length !== target.primaryKey.length ||
        source.primaryKey.some((name, i) => {
            const kind = sourceColumns.get(name)?.keyKind;
            return target.primaryKey[i] !== name || !kind || kind !== targetColumns.get(name)?.keyKind;
        })
    )
        throw new TableComparisonError('UnsupportedKey');

    return {
        primaryKey: source.primaryKey,
        columns: [...new Set([...sourceColumns.keys(), ...targetColumns.keys()])]
            .filter(name => !source.primaryKey.includes(name))
            .map(name => {
                const left = sourceColumns.get(name);
                const right = targetColumns.get(name);
                return { name, supported: Boolean(left?.valueKind && left.valueKind === right?.valueKind && (left.valueKind !== 'temporal' || left.dataType === right.dataType)) };
            }),
    };
}

function compareKeys(left: string[], right: string[], kinds: TableComparisonKeyKind[]) {
    for (const [index, kind] of kinds.entries()) {
        const a = left[index];
        const b = right[index];
        if (a === b) continue;
        if (kind === 'binary-text') {
            const order = Buffer.compare(Buffer.from(a), Buffer.from(b));
            if (order) return order;
        } else {
            const order = BigInt(a) - BigInt(b);
            if (order < BigInt(0)) return -1;
            if (order > BigInt(0)) return 1;
        }
    }
    return 0;
}

function normalizeDecimal(value: TableComparisonValue) {
    return value?.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') ?? null;
}

function cell(value: TableComparisonValue) {
    return { value: value?.slice(0, 256) ?? null, truncated: (value?.length ?? 0) > 256 };
}

function cursor(snapshot: TableComparisonSnapshot, columns: string[], kinds: TableComparisonKeyKind[], limit: number, signal: AbortSignal) {
    let batch: TableComparisonValue[][] = [];
    let index = 0;
    let after: string[] | undefined;
    let exhausted = false;
    let consumed = 0;
    const pageSize = 128;
    return {
        get consumed() {
            return consumed;
        },
        async peek() {
            signal.throwIfAborted();
            if (index === batch.length && !exhausted) {
                const size = Math.min(pageSize, limit + 1 - consumed);
                batch = await snapshot.readPage(columns, after, size);
                index = 0;
                exhausted = batch.length < size;
            }
            const row = batch[index];
            if (!row) return null;
            const key = row.slice(0, kinds.length).map(value => {
                if (value === null) throw new TableComparisonError('UnsupportedKey');
                return value;
            });
            if (after && compareKeys(after, key, kinds) >= 0) throw new TableComparisonError('UnsupportedKey');
            return { key, row };
        },
        advance(key: string[]) {
            after = key;
            index++;
            consumed++;
        },
    };
}

export async function compareSnapshots(
    source: TableComparisonSnapshot,
    target: TableComparisonSnapshot,
    columns: string[],
    limit: number,
    signal: AbortSignal,
): Promise<DataCompareResult> {
    const plan = planComparison(source, target);
    const supported = new Set(plan.columns.filter(column => column.supported).map(column => column.name));
    if (columns.some(column => !supported.has(column))) throw new TableComparisonError('UnsupportedValue');
    const excludedColumns = plan.columns.filter(column => !columns.includes(column.name)).map(column => column.name);
    const byName = new Map(source.columns.map(column => [column.name, column]));
    const kinds = plan.primaryKey.map(name => byName.get(name)!.keyKind!);
    const fields = [...plan.primaryKey, ...columns];
    const left = cursor(source, fields, kinds, limit, signal);
    const right = cursor(target, fields, kinds, limit, signal);
    const result: DataCompareResult = {
        coverage: 'full',
        primaryKey: plan.primaryKey,
        excludedColumns,
        scannedSource: 0,
        scannedTarget: 0,
        sourceOnly: 0,
        targetOnly: 0,
        changed: 0,
        detailLimit: MAX_DETAILS,
        details: [],
    };

    for (;;) {
        const a = await left.peek();
        const b = await right.peek();
        if (!a && !b) break;
        // Stop at the first unscanned key of either side. Later rows could still have a match there.
        if ((a && left.consumed === limit) || (b && right.consumed === limit)) {
            result.coverage = 'limited';
            break;
        }
        const order = a && b ? compareKeys(a.key, b.key, kinds) : a ? -1 : 1;
        if (a && order < 0) {
            result.sourceOnly++;
            if (result.details.length < MAX_DETAILS) result.details.push({ kind: 'sourceOnly', key: a.key.map(cell), fields: [] });
            left.advance(a.key);
        } else if (b && order > 0) {
            result.targetOnly++;
            if (result.details.length < MAX_DETAILS) result.details.push({ kind: 'targetOnly', key: b.key.map(cell), fields: [] });
            right.advance(b.key);
        } else if (a && b) {
            const changes = columns.flatMap((name, i) => {
                const av = a.row[kinds.length + i];
                const bv = b.row[kinds.length + i];
                const kind = byName.get(name)?.valueKind;
                const normalized = kind === 'decimal' || kind === 'temporal' ? normalizeDecimal : (value: TableComparisonValue) => value;
                return normalized(av) === normalized(bv) ? [] : [{ name, source: cell(av), target: cell(bv) }];
            });
            if (changes.length) {
                result.changed++;
                if (result.details.length < MAX_DETAILS) result.details.push({ kind: 'changed', key: a.key.map(cell), fields: changes });
            }
            left.advance(a.key);
            right.advance(b.key);
        }
    }
    result.scannedSource = left.consumed;
    result.scannedTarget = right.consumed;
    return result;
}
