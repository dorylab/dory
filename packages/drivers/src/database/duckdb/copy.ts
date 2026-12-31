import { chmod, constants, copyFile, stat } from 'node:fs/promises';
import type { DriverConfig } from '../../types';
import { closeDuckDbConnection, isMotherDuckConfig, openDuckDbConnection } from './runtime';

// A live file can have committed changes in the WAL. Keep the native handle
// open during the copy, checkpoint writers and discard a racing snapshot.
export async function copyDuckDbFile(config: DriverConfig, destination: string) {
    if (config.type !== 'duckdb' || isMotherDuckConfig(config) || !config.path) throw new Error('Expected a local DuckDB file.');
    const source = await openDuckDbConnection({ ...config, options: { ...config.options, createIfMissing: false } });
    try {
        const info = await source.connection.runAndReadAll('SELECT readonly FROM duckdb_databases() WHERE database_name = current_database()');
        const readonly = info.getRowObjectsJson()[0]?.readonly;
        if (typeof readonly !== 'boolean') throw new Error('Cannot verify DuckDB access.');
        if (!readonly) await source.connection.run('CHECKPOINT');
        const before = await stat(source.databasePath, { bigint: true });
        if (!before.isFile() || !before.size) throw new Error('Invalid DuckDB file.');
        await copyFile(source.databasePath, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
        const wal = await stat(source.databasePath + '.wal').catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        const after = await stat(source.databasePath, { bigint: true });
        if (wal?.size || before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
            throw new Error('DuckDB changed during copy.');
        }
    } finally {
        closeDuckDbConnection(source);
    }

    await chmod(destination, 0o600);
    const copy = await openDuckDbConnection({ id: config.id, type: 'duckdb', host: '', path: destination, duckDbPolicy: 'restricted', options: { access_mode: 'READ_WRITE' } });
    try {
        const info = await copy.connection.runAndReadAll('SELECT database_name FROM duckdb_databases() WHERE database_name = current_database() AND NOT readonly');
        const database = info.getRowObjectsJson()[0]?.database_name;
        if (typeof database !== 'string') throw new Error('DuckDB copy is not writable.');
        return database;
    } finally {
        closeDuckDbConnection(copy);
    }
}
