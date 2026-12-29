import type { LocalFileRelationManifest, UploadedTable } from '@dory/shared/types/local-files';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { executeDuckDbQuery } from './runtime';
import { buildReadSql } from '@dory/files';
import type { BaseConnection } from '@dory/drivers/core';
import { DuckDbDatasource } from './datasource';
import { loadExcel, withConnection } from './file-reader';

type FileRelation = LocalFileRelationManifest & { excelHeader?: boolean };

const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

// The service authorizes the source. Only this short-lived reader gets an
// exception for it. Never grant user SQL access to the original, even for COPY.
async function readLocalFile(relation: FileRelation, requestSignal?: AbortSignal, destination?: { writer: DuckDBConnection; schema: string; table: string; createOnly?: boolean }) {
    return withConnection(async (reader, signal) => {
        if (relation.sourceType === 'excel') await loadExcel(reader);
        await reader.run(`SET allowed_paths = ['${relation.duckdbPath.replaceAll("'", "''")}']`);
        await reader.run('SET enable_external_access = false');
        await reader.run('SET lock_configuration = true');
        const sql = buildReadSql(relation, relation.excelHeader);
        const columns = (await reader.runAndReadAll(`DESCRIBE ${sql}`)).getRowObjectsJson();
        const fields = columns.map(column => ({ name: String(column.column_name), type: String(column.column_type) }));
        if (!destination) return { columns: fields };
        const { writer, schema, table } = destination;
        const definitions = columns.map(column => `${identifier(String(column.column_name))} ${column.column_type}`);
        const result = await reader.stream(sql);
        await writer.run(`CREATE ${destination.createOnly ? '' : 'OR REPLACE '}TABLE ${identifier(schema)}.${identifier(table)} (${definitions.join(', ')})`);
        const appender = await writer.createAppender(table, schema);
        let hasRows = false;
        try {
            for await (const chunk of result) {
                signal.throwIfAborted();
                appender.appendDataChunk(chunk);
                if (chunk.rowCount > 0) hasRows = true;
            }
        } finally {
            appender.closeSync();
        }
        signal.throwIfAborted();
        return { columns: fields, hasRows };
    }, requestSignal);
}

export async function readLocalFileSchema(relation: FileRelation, signal: AbortSignal) {
    return (await readLocalFile(relation, signal)).columns;
}

export type LocalFilesTransaction = {
    commit(): Promise<void>;
    command(sql: string): Promise<void>;
    query<Row>(sql: string): ReturnType<typeof executeDuckDbQuery<Row>>;
    cache(schema: string, table: string, relation: Parameters<typeof buildReadSql>[0], createOnly?: boolean): Promise<void>;
};

// All sheets, views and validation queries share one dedicated transaction.
// A pooled console query must never join an in-progress file replacement.
export async function withLocalFilesTransaction<T>(database: BaseConnection, action: (tx: LocalFilesTransaction) => Promise<T>) {
    if (!(database instanceof DuckDbDatasource) || database.getHandle().mode !== 'local') throw new Error('Expected a local DuckDB workspace.');
    const base = database.getHandle();
    const connection = await base.instance.connect();
    const handle = { ...base, connection, inUse: false };
    try {
        await connection.run('BEGIN TRANSACTION');
        let committed = false;
        async function commit() {
            if (committed) return;
            await connection.run('COMMIT');
            committed = true;
        }
        const result = await action({
            commit,
            async command(sql) {
                await executeDuckDbQuery(handle, sql);
            },
            query: <Row>(sql: string) => executeDuckDbQuery<Row>(handle, sql),
            cache: async (schema, table, relation, createOnly) => {
                await readLocalFile(relation, undefined, { writer: connection, schema, table, createOnly });
            },
        });
        await commit();
        return result;
    } finally {
        // Closing also rolls back an interrupted refresh.
        connection.closeSync();
    }
}

// Build in a fresh, unpublished database. Only the private reader may open
// the staged file. A failed build never changes the currently served snapshot.
export async function writeUploadSnapshot(file: string, selected: FileRelation[], signal?: AbortSignal) {
    const instance = await DuckDBInstance.create(file, {
        enable_external_access: 'false',
        lock_configuration: 'true',
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
        threads: '2',
        memory_limit: '512MB',
        max_temp_directory_size: '512MB',
    });
    try {
        const writer = await instance.connect();
        try {
            const tables: UploadedTable[] = [];
            await writer.run('BEGIN TRANSACTION');
            for (const relation of selected) {
                signal?.throwIfAborted();
                const result = await readLocalFile(relation, signal, { writer, schema: 'main', table: relation.relationName, createOnly: true });
                tables.push({ excelHeader: relation.excelHeader, sheetName: relation.sheetName, relationName: relation.relationName, ...result });
            }
            signal?.throwIfAborted();
            await writer.run('COMMIT');
            await writer.run('CHECKPOINT');
            return tables;
        } finally {
            writer.closeSync();
        }
    } finally {
        instance.closeSync();
    }
}
