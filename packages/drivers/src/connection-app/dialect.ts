import type { AppFilter, AppViewConfig, FieldPath, TableRef } from '@getdory/app-protocol';
import { connectionEngine } from '@getdory/app-protocol';
import type { DriverQueryParams } from '@dory/drivers/core';
import type { TableColumnInfo } from '@dory/drivers/types';
import { AppQueryError } from './errors';

const comparisons = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const numeric = /\b(?:u?int(?:8|16|32|64|128|256)?|[a-z]*int|float\d*|double|real|decimal\d*|numeric)\b/i;

// Each placeholder is an internal token that cannot appear in an identifier.
// Rendering after composition lets repeated expressions use positional parameters
// in exactly the order expected by the wire driver.
export class AppDialect {
    readonly driver: ReturnType<typeof connectionEngine.parse>;
    readonly fields = new Map<string, string>();
    readonly relation: string;
    private readonly bindings: string[] = [];

    constructor(
        driver: string,
        source: TableRef,
        columns: TableColumnInfo[],
        private readonly config?: AppViewConfig,
    ) {
        this.driver = connectionEngine.parse(driver);
        if (!columns.length) throw new AppQueryError('App table contains no accessible columns');
        for (const { columnName, columnType } of columns) {
            if (/^__dory_/i.test(columnName)) throw new AppQueryError('Reserved app column prefix: __dory_');
            this.fields.set(columnName, columnType ?? '');
        }
        const parts = this.driver === 'duckdb' ? [source.database, source.schema || 'main', source.table] : [source.database, source.table];
        if (source.schema && this.driver !== 'duckdb' && source.schema !== source.database) throw new AppQueryError('Unexpected schema for this database');
        this.relation = parts.map(part => this.quote(part)).join('.');
        if (config) {
            for (const field of [
                config.timeField,
                config.message,
                config.severity,
                config.service,
                config.host,
                config.spanId,
                config.traceId,
                config.uniqueId,
                ...(config.attributes ?? []),
            ]) {
                if (field !== undefined) this.column(field);
            }
        }
    }

    private get mysql() {
        return this.driver === 'starrocks' || this.driver === 'doris';
    }

    private quote(name: string) {
        // mysql2's positional interpolation can mistake '?' in a name for a bind.
        if (!name || name.includes('\0') || (this.mysql && /[?\\]/.test(name))) throw new AppQueryError('Unsupported identifier in app table');
        if (this.driver === 'duckdb') return '"' + name.replaceAll('"', '""') + '"';
        return '`' + name.replaceAll('\\', '\\\\').replaceAll('`', '``') + '`';
    }

    column(name: string) {
        if (!this.fields.has(name)) throw new AppQueryError('Unknown field in app view');
        return this.quote(name);
    }

    bind(value: string) {
        return `\0${this.bindings.push(value) - 1}\0`;
    }

    render(template: string): { sql: string; params: DriverQueryParams; explain: string } {
        const named: Record<string, string> = {};
        const positional: string[] = [];
        const token = /\0(\d+)\0/g;
        const sql = template.replace(token, (_match, index: number) => {
            const value = this.bindings[index];
            if (this.driver === 'clickhouse') {
                named['p' + index] = value;
                return `{p${index}:String}`;
            }
            // In MySQL text protocol, escaping rules depend on SQL_MODE. Encode
            // non-trivial strings so user values can never change SQL syntax.
            if (this.mysql && /['\\\0\r\n\x1a]/.test(value)) {
                positional.push(Buffer.from(value).toString('hex'));
                return 'CAST(unhex(?) AS STRING)';
            }
            positional.push(value);
            return '?';
        });
        const explain = template.replace(token, (_match, index: number) => {
            const value = this.bindings[index];
            if (!/['\\\x00-\x1f]/.test(value)) return "'" + value + "'";
            const hex = `unhex('${Buffer.from(value).toString('hex')}')`;
            return this.mysql ? `CAST(${hex} AS STRING)` : this.driver === 'duckdb' ? `decode(${hex})` : hex;
        });
        return { sql, params: this.driver === 'clickhouse' ? named : positional, explain };
    }

    asText(expression: string) {
        return this.driver === 'clickhouse' ? `toString(${expression})` : `CAST(${expression} AS ${this.mysql ? 'STRING' : 'VARCHAR'})`;
    }

    int64(value: bigint) {
        if (BigInt.asIntN(64, value) !== value) throw new AppQueryError('Time is outside the signed nanosecond range');
        const ref = this.bind(String(value));
        return this.driver === 'clickhouse' ? `toInt64(${ref})` : `CAST(${ref} AS BIGINT)`;
    }

    time(config: AppViewConfig) {
        const col = this.column(config.timeField);
        const type = this.fields.get(config.timeField)!;
        if (config.timeUnit !== 'native') {
            if (type && !numeric.test(type)) throw new AppQueryError('Unix timestamp mapping requires a numeric field');
            const mult = { s: 1000000000, ms: 1000000, us: 1000, ns: 1 }[config.timeUnit];
            const n = this.driver === 'clickhouse' ? `toInt64(${col})` : `CAST(${col} AS BIGINT)`;
            return mult === 1 ? n : `(${n} * ${mult})`;
        }
        if (type && !/date|timestamp/i.test(type)) throw new AppQueryError('Select the precision for a numeric Unix timestamp');
        switch (this.driver) {
            case 'clickhouse':
                return `toUnixTimestamp64Nano(toDateTime64(${col}, 9))`;
            case 'duckdb':
                return `epoch_ns(${col})`;
            case 'doris':
                return `(microsecond_timestamp(${col}) * 1000)`;
            case 'starrocks':
                return `(unix_timestamp(${col}) * 1000000000 + CAST(date_format(${col}, '%f') AS BIGINT) * 1000)`;
        }
    }

    bucket(ns: string, start: string, width: string) {
        const diff = `(${ns} - ${start})`;
        if (this.driver === 'clickhouse') return `intDiv(${diff}, ${width})`;
        return `${diff} ${this.mysql ? 'DIV' : '//'} ${width}`;
    }

    field([name, ...path]: FieldPath): string {
        const col = this.column(name);
        const type = this.fields.get(name)!;
        if (!path.length) {
            if (/^variant\b/i.test(type)) return this.driver === 'duckdb' ? `CAST(${col} AS JSON)` : this.asText(col);
            return col;
        }
        if (!this.config?.attributes?.includes(name)) throw new AppQueryError('Dynamic path outside mapped app attributes');
        switch (this.driver) {
            case 'duckdb': {
                const pointer = '/' + path.map(key => key.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
                return `json_extract_string(TRY_CAST(${col} AS JSON), ${this.bind(pointer)})`;
            }
            case 'clickhouse': {
                const json = /\b(?:json|map|tuple|variant|object)\b/i.test(type) ? `toJSONString(${col})` : col;
                return `JSONExtract(${json}, ${path.map(key => this.bind(key)).join(', ')}, 'Nullable(String)')`;
            }
            case 'starrocks':
            case 'doris': {
                // Doris VARIANT can normalize dotted keys to subcolumns during
                // ingestion. Native subscripting can still address those keys.
                if (this.driver === 'doris' && /^variant\b/i.test(type)) {
                    return this.asText(col + path.map(key => '[' + this.bind(key) + ']').join(''));
                }
                const pointer = '$.' + path.map(key => JSON.stringify(key)).join('.');
                const fn = this.driver === 'starrocks' ? 'get_json_string' : 'json_extract_string';
                const json = this.driver === 'starrocks' && /^json\b/i.test(type) ? `json_string(${col})` : this.asText(col);
                return `${fn}(${json}, ${this.bind(pointer)})`;
            }
        }
    }

    private number(expression: string) {
        if (this.driver === 'duckdb') return `TRY_CAST(${expression} AS DOUBLE)`;
        if (this.driver === 'clickhouse') return `toFloat64OrNull(${expression})`;
        return `CAST(${expression} AS DOUBLE)`;
    }

    filter({ field, op, value }: AppFilter) {
        const expression = this.field(field);
        if (op === 'exists' || op === 'notExists') return `${expression} IS ${op === 'exists' ? 'NOT ' : ''}NULL`;
        const text = this.asText(expression);
        if (op === 'in') {
            if (!Array.isArray(value) || !value.length) throw new AppQueryError('Expected a non-empty list');
            return `${text} IN (${value.map(item => this.bind(String(item))).join(', ')})`;
        }
        if (value === undefined || Array.isArray(value)) throw new AppQueryError('Expected a filter value');
        const rhs = this.bind(String(value));
        if (op === 'contains' || op === 'notContains') {
            const pos = this.driver === 'clickhouse' ? `positionCaseInsensitiveUTF8(${text}, ${rhs})` : `instr(lower(${text}), lower(${rhs}))`;
            return `${pos} ${op === 'contains' ? '>' : '='} 0`;
        }
        const range = op !== 'eq' && op !== 'neq';
        const useNumber =
            range &&
            (typeof value === 'number' || (field.length === 1 && numeric.test(this.fields.get(field[0])!)) || (field.length > 1 && /^[-+]?\d+(?:\.\d+)?$/.test(String(value))));
        return useNumber ? `${this.number(text)} ${comparisons[op]} ${this.number(rhs)}` : `${text} ${comparisons[op]} ${rhs}`;
    }
}
