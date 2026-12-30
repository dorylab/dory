import { access } from 'node:fs/promises';
import path from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Use the linked desktop extension or the signed extension provisioned at build time. */
export async function loadExcel(connection: DuckDBConnection) {
    const loaded = await connection.runAndReadAll("SELECT 1 FROM duckdb_extensions() WHERE extension_name = 'excel' AND loaded");
    if (loaded.currentRowCount > 0) return;

    const candidates = [
        path.resolve(process.cwd(), 'public/resources/duckdb/excel.duckdb_extension'),
        path.resolve(process.cwd(), 'apps/web/public/resources/duckdb/excel.duckdb_extension'),
    ];
    let extension: string | undefined;
    for (const candidate of candidates) {
        if (
            await access(candidate).then(
                () => true,
                () => false,
            )
        ) {
            extension = candidate;
            break;
        }
    }
    if (!extension) throw new Error('The bundled DuckDB Excel extension is missing. Run the extension preparation step and rebuild this deployment.');
    await connection.run(`LOAD ${literal(extension)}`);
}

export async function withConnection<T>(action: (connection: DuckDBConnection, signal: AbortSignal) => Promise<T>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const instance = await DuckDBInstance.create(':memory:', { memory_limit: '512MB', threads: '2', autoinstall_known_extensions: 'false', autoload_known_extensions: 'false' });
    const connection = await instance.connect();
    const timeout = AbortSignal.timeout(60_000);
    const executionSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const interrupt = () => connection.interrupt();
    executionSignal.addEventListener('abort', interrupt, { once: true });
    try {
        executionSignal.throwIfAborted();
        const result = await action(connection, executionSignal);
        executionSignal.throwIfAborted();
        return result;
    } finally {
        executionSignal.removeEventListener('abort', interrupt);
        connection.closeSync();
        instance.closeSync();
    }
}
