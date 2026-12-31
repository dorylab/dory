import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyDuckDbFile } from '../../src/database/duckdb/copy';
import { DuckDbDatasource } from '../../src/database/duckdb/datasource';
import { compileWorkWrites, executeWorkStep, listWorkWriteDatabases } from '../../src/work-writes';

for (const duckDbPolicy of ['desktop', 'restricted'] as const) {
    test(`DuckDB file copy preserves committed rows and isolates Work writes (${duckDbPolicy})`, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'duckdb-copy-'));
        const original = join(dir, 'original.duckdb');
        const destination = join(dir, 'workspace.duckdb');
        const config = { type: 'duckdb' as const, host: '', id: 'source', path: original, duckDbPolicy };
        const seed = new DuckDbDatasource({ ...config, duckDbPolicy: 'desktop', options: { createIfMissing: true } });
        const source = new DuckDbDatasource({ ...config, options: { instanceOptions: { access_mode: 'READ_ONLY' } } });
        const copy = new DuckDbDatasource({ ...config, path: destination, id: 'copy' });
        try {
            await seed.init();
            await seed.query('CREATE TABLE stories AS SELECT 1 AS id');
            await seed.close();
            await source.init();
            assert.deepEqual(await listWorkWriteDatabases(source), []);
            const database = await copyDuckDbFile(source.config, destination);
            await copy.init();
            assert.deepEqual(await listWorkWriteDatabases(copy), [database]);
            assert.deepEqual((await copy.query('SELECT * FROM stories')).rows, [{ id: 1 }]);
            const steps = await compileWorkWrites(copy, {
                connectionId: 'copy',
                database,
                operations: [
                    {
                        kind: 'createTable',
                        table: 'samples',
                        columns: [
                            { name: 'id', type: 'integer' },
                            { name: 'title', type: 'varchar' },
                        ],
                    },
                    {
                        kind: 'insert',
                        table: 'samples',
                        columns: ['id', 'title'],
                        rows: [
                            [1, 'one'],
                            [2, 'two'],
                            [3, 'three'],
                        ],
                    },
                ],
            });
            for (const step of steps) await executeWorkStep(copy, database, step, step.kind);
            assert.deepEqual((await copy.query('SELECT title FROM samples ORDER BY id')).rows, [{ title: 'one' }, { title: 'two' }, { title: 'three' }]);
            assert.deepEqual((await source.query("SELECT table_name FROM duckdb_tables() WHERE table_name = 'samples'")).rows, []);
            await assert.rejects(copyDuckDbFile(source.config, destination), { code: 'EEXIST' });
            const next = join(dir, 'next.duckdb');
            await copyDuckDbFile(copy.config, next);
            const snapshot = new DuckDbDatasource({ ...config, id: 'next', path: next });
            try {
                await snapshot.init();
                assert.equal((await snapshot.query('SELECT * FROM samples')).rows.length, 3);
            } finally {
                await snapshot.close();
            }
        } finally {
            await Promise.all([seed.close(), source.close(), copy.close()]);
            await rm(dir, { recursive: true, force: true });
        }
    });
}
