import type { Pool, RowDataPacket } from 'mysql2/promise';

import { TableComparisonError, type TableComparisonColumn, type TableComparisonSnapshot } from '../../../types/table-comparison';
import { quoteMysqlIdentifier, quoteMysqlQualifiedTable } from '../runtime';

const COLUMN_BYTES = 4096;
const INTEGER_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'bigint']);
const TEMPORAL_TYPES = new Set(['date', 'datetime', 'timestamp', 'time', 'year']);
const SYSTEM_DATABASES = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);

type ColumnMetadata = RowDataPacket & {
    name: string;
    dataType: string;
    maxBytes: number | string | null;
    collation: string | null;
    charset: string | null;
    pkPosition: number | null;
};

function classify(column: ColumnMetadata): TableComparisonColumn {
    const { name, dataType, collation, charset } = column;
    const bytes = Number(column.maxBytes);
    const bounded = bytes > 0 && bytes <= COLUMN_BYTES;
    const text = bounded && (dataType === 'char' || dataType === 'varchar') && (charset === 'utf8mb4' || charset === 'ascii' || charset === 'utf8mb3');
    const integer = INTEGER_TYPES.has(dataType);
    return {
        name,
        dataType,
        valueKind: integer
            ? 'integer'
            : dataType === 'decimal'
              ? 'decimal'
              : TEMPORAL_TYPES.has(dataType)
                ? 'temporal'
                : text
                  ? 'text'
                  : bounded && (dataType === 'binary' || dataType === 'varbinary')
                    ? 'binary'
                    : null,
        keyKind: integer ? 'integer' : text && dataType === 'varchar' && collation === 'utf8mb4_0900_bin' ? 'binary-text' : null,
    };
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

export async function openMySqlTableComparisonSnapshot(pool: Pool, database: string, table: string, signal: AbortSignal): Promise<TableComparisonSnapshot> {
    if (SYSTEM_DATABASES.has(database.toLowerCase())) throw new TableComparisonError('UnsupportedTable');
    signal.throwIfAborted();
    const acquiring = pool.getConnection();
    const connection = await waitFor(acquiring, signal).catch(error => {
        void acquiring.then(
            late => late.release(),
            () => undefined,
        );
        throw error;
    });
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', close);
        connection.destroy();
    };
    signal.addEventListener('abort', close, { once: true });
    const execute = <T extends RowDataPacket[] | RowDataPacket[][]>(sql: string, values: (number | string)[] = [], rowsAsArray = false) => {
        signal.throwIfAborted();
        return waitFor(connection.execute<T>({ sql, timeout: 7_000, rowsAsArray }, values), signal);
    };

    try {
        await waitFor(connection.reset(), signal);
        const [version] = await execute<(RowDataPacket & { version: string; vendor: string })[]>('SELECT VERSION() AS version, @@version_comment AS vendor');
        if (!version[0] || !/^8\.0\./.test(version[0].version) || !/^MySQL\b/i.test(version[0].vendor)) throw new TableComparisonError('UnsupportedServer');
        await execute("SET SESSION time_zone = '+00:00'");
        // SET TRANSACTION and START TRANSACTION use the text protocol on MySQL.
        for (const sql of ['SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', 'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY']) {
            signal.throwIfAborted();
            await waitFor(connection.query({ sql, timeout: 7_000 }), signal);
        }
        const tableRef = quoteMysqlQualifiedTable(database, table);
        const checkTable = async () => {
            const [tables] = await execute<(RowDataPacket & { engine: string })[]>(
                `SELECT ENGINE AS engine FROM information_schema.TABLES
                 WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? AND TABLE_TYPE = 'BASE TABLE'`,
                [database, table],
            );
            if (tables.length !== 1 || tables[0].engine !== 'InnoDB') throw new TableComparisonError('UnsupportedTable');
        };
        await checkTable();
        await execute(`SELECT 1 FROM ${tableRef} LIMIT 0`);
        await checkTable();
        const [metadata] = await execute<ColumnMetadata[]>(
            `SELECT c.COLUMN_NAME AS name, c.DATA_TYPE AS dataType, c.CHARACTER_OCTET_LENGTH AS maxBytes,
                    c.COLLATION_NAME AS collation, c.CHARACTER_SET_NAME AS charset, k.ORDINAL_POSITION AS pkPosition
             FROM information_schema.COLUMNS c
             LEFT JOIN information_schema.KEY_COLUMN_USAGE k
               ON BINARY c.TABLE_SCHEMA = BINARY k.TABLE_SCHEMA AND BINARY c.TABLE_NAME = BINARY k.TABLE_NAME
              AND BINARY c.COLUMN_NAME = BINARY k.COLUMN_NAME AND k.CONSTRAINT_NAME = 'PRIMARY'
             WHERE BINARY c.TABLE_SCHEMA = BINARY ? AND BINARY c.TABLE_NAME = BINARY ?
             ORDER BY c.ORDINAL_POSITION`,
            [database, table],
        );
        const primaryKey = metadata.filter(column => column.pkPosition != null).sort((a, b) => Number(a.pkPosition) - Number(b.pkPosition));
        if (!primaryKey.length || primaryKey.some((column, index) => Number(column.pkPosition) !== index + 1)) throw new TableComparisonError('UnsupportedKey');
        const columns = metadata.map(classify);
        const byName = new Map(columns.map(column => [column.name, column]));
        const keys = primaryKey.map(column => quoteMysqlIdentifier(column.name));

        return {
            columns,
            primaryKey: primaryKey.map(column => column.name),
            async readPage(fields, after, limit) {
                const selected = fields.map(name => {
                    const column = byName.get(name);
                    if (!column?.valueKind) throw new TableComparisonError('UnsupportedValue');
                    return column;
                });
                const projection = selected.map(column => {
                    const identifier = quoteMysqlIdentifier(column.name);
                    if (column.valueKind === 'text') return `HEX(CONVERT(${identifier} USING utf8mb4))`;
                    if (column.valueKind === 'binary') return `HEX(${identifier})`;
                    return `CAST(${identifier} AS CHAR CHARACTER SET ascii)`;
                });
                const values: (number | string)[] = [];
                const bindKey = (index: number) => {
                    const value = after![index];
                    if (byName.get(primaryKey[index].name)?.keyKind === 'binary-text') {
                        values.push(Buffer.from(value, 'utf8').toString('hex'));
                        return 'CONVERT(UNHEX(?) USING utf8mb4) COLLATE utf8mb4_0900_bin';
                    }
                    values.push(value);
                    return 'CAST(? AS DECIMAL(65,0))';
                };
                const where = after
                    ? `WHERE ${keys
                          .map((key, index) => {
                              const equal = keys.slice(0, index).map((prefix, i) => `${prefix} = ${bindKey(i)}`);
                              return `(${[...equal, `${key} > ${bindKey(index)}`].join(' AND ')})`;
                          })
                          .join(' OR ')}`
                    : '';
                if (!Number.isInteger(limit) || limit < 1 || limit > 128) throw new RangeError('Invalid comparison page size');
                const [rows] = await execute<RowDataPacket[][]>(`SELECT ${projection.join(', ')} FROM ${tableRef} ${where} ORDER BY ${keys.join(', ')} LIMIT ${limit}`, values, true);
                return rows.map(row =>
                    selected.map((column, index) => {
                        const value = row[index] as unknown;
                        if (value === null) return null;
                        if (typeof value !== 'string') throw new TableComparisonError('UnsupportedValue');
                        return column.valueKind === 'text' ? Buffer.from(value, 'hex').toString('utf8') : value;
                    }),
                );
            },
            close,
        };
    } catch (error) {
        close();
        throw error;
    }
}
