// Exercise the packaged Node binding with no previously installed extensions.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { DuckDBInstance } = createRequire(import.meta.url)(path.resolve(process.argv[2], 'node_modules/@duckdb/node-api'));
const fixture = fileURLToPath(new URL('../test-fixtures/open-files/dory-open-files-test.xlsx', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'dory-excel-check-'));
try {
    const instance = await DuckDBInstance.create(':memory:', {
        extension_directory: directory,
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
    });
    try {
        const connection = await instance.connect();
        try {
            const extensions = await connection.runAndReadAll("SELECT install_mode FROM duckdb_extensions() WHERE extension_name = 'excel'");
            assert.equal(extensions.getRowObjectsJson()[0]?.install_mode, 'STATICALLY_LINKED');
            await connection.run('LOAD excel');
            for (const sheet of ['Orders', 'Customers']) {
                const rows = await connection.runAndReadAll('SELECT count(*) AS n FROM read_xlsx($1, sheet = $2)', [fixture, sheet]);
                assert.ok(Number(rows.getRowObjectsJson()[0].n) > 0);
            }
            assert.deepEqual(await readdir(directory), []);
        } finally {
            connection.closeSync();
        }
    } finally {
        instance.closeSync();
    }
} finally {
    await rm(directory, { recursive: true, force: true });
}
console.log('Packaged DuckDB read multiple Excel sheets offline.');
