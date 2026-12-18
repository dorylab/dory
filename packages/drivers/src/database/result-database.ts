import { DuckDBInstance } from '@duckdb/node-api';
import Database from 'better-sqlite3';

import { createDataSchema, rowDataStream, type DataSource } from '@dory/data-plane';
import type { DataWriter, ImportExecutionPlan } from '@dory/import';
import type { ResultFile, ResultType } from '@getdory/app-protocol';
import { DuckDbImportWriter } from './duckdb/import-writer';
import { SqliteImportWriter } from './sqlite/import-writer';
import { quoteDouble } from './shared/import-writer';
import { createLocalDatabaseFile } from './local-database-file';

const types = { string: 'VARCHAR', int64: 'BIGINT', float64: 'DOUBLE', boolean: 'BOOLEAN' };

function convert(value: unknown, type: ResultType) {
    if (value == null) return null;
    if (type === 'string') return String(value);
    if (type === 'boolean') {
        if (typeof value === 'boolean') return value;
        if (value === 1 || value === 'true' || value === '1') return true;
        if (value === 0 || value === 'false' || value === '0') return false;
    } else if (typeof value === 'number' || (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) {
        const n = Number(value);
        if (type === 'float64' && Number.isFinite(n)) return n;
        if (type === 'int64' && Number.isSafeInteger(n)) return n;
    }
    throw Error('INVALID_RESULT_TYPE');
}

// The caller owns the private staging directory and publishes only after all handles close.
export async function writeResultDatabase(file: string, input: ResultFile, signal: AbortSignal) {
    const { format, table, fields, result } = input;
    if (format !== 'sqlite' && format !== 'duckdb') throw Error('INVALID_REQUEST');
    signal.throwIfAborted();
    const rows = result.rows.map(row => fields.map((field, i) => convert(Object.hasOwn(row, result.columns[i]) ? row[result.columns[i]] : null, field.type)));
    const columns = fields.map(field => ({ name: field.name, type: types[field.type] }));
    const metadata = { source: 'app-results' };
    const dataSource: DataSource = {
        metadata,
        schema: createDataSchema(columns),
        rowCount: rows.length,
        async open(options) {
            return rowDataStream({ ...options, columns, rows, metadata, rowCount: rows.length });
        },
    };
    const plan: ImportExecutionPlan = {
        target: { mode: 'create', table },
        mode: 'append',
        batchSize: 500,
        sourceSchemaHash: 'app-results',
        transform: { version: 'dory.transform.v1', operations: [] },
        columns: fields.map((field, order) => ({ source: result.columns[order], target: field.name, targetType: field.type, order, ignored: false })),
    };
    const write = async (writer: DataWriter) => {
        const written = await writer.write({ dataSource, plan, batchSize: plan.batchSize, signal, onProgress: () => {} });
        if (written.insertedRows !== rows.length) throw Error('RESULT_COUNT_MISMATCH');
    };
    await createLocalDatabaseFile(format, file);
    const count = 'SELECT count(*) FROM ' + quoteDouble(table);
    if (format === 'sqlite') {
        await write(new SqliteImportWriter(() => new Database(file)));
        const reader = new Database(file, { readonly: true });
        try {
            if (reader.prepare(count).pluck().get() !== rows.length) throw Error('RESULT_COUNT_MISMATCH');
        } finally {
            reader.close();
        }
        return;
    }
    const db = await DuckDBInstance.create(file);
    try {
        const connection = await db.connect();
        try {
            await write(new DuckDbImportWriter(() => connection));
            if (Number((await connection.runAndReadAll(count)).getRows()[0][0]) !== rows.length) throw Error('RESULT_COUNT_MISMATCH');
            await connection.run('CHECKPOINT');
        } finally {
            connection.closeSync();
        }
    } finally {
        db.closeSync();
    }
}
