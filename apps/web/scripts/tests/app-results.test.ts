import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import Database from 'better-sqlite3';
import { resultFileSchema, resultSetSchema, type ResultFile } from '@getdory/app-protocol';

import { resultSourceFile, resultSourceName } from '../../lib/apps/result-import';
import { saveResultFile } from '../../lib/server/apps/save-result-file';

const result = {
    name: 'hot',
    columns: ['title', 'score', 'ratio', 'flag'],
    rows: [
        { title: '=1,"中文"\n', score: 42, ratio: 1.5, flag: true },
        { title: 'two', score: null, ratio: -1.5, flag: false },
    ],
};
const input: ResultFile = {
    result,
    table: 'select "test"',
    format: 'sqlite',
    fields: [
        { name: 'heading', type: 'string' },
        { name: 'count', type: 'int64' },
        { name: 'ratio', type: 'float64' },
        { name: 'active', type: 'boolean' },
    ],
};
const signal = new AbortController().signal;
test('only explicit scalar columns cross the bridge, wizard upload is NDJSON in column order', async () => {
    assert.equal(resultSetSchema.safeParse({ ...result, path: '/tmp' }).success, false);
    assert.equal(resultSetSchema.safeParse({ ...result, rows: [{ title: {} }] }).success, false);
    assert.equal(resultFileSchema.safeParse({ ...input, fields: input.fields.map(field => ({ ...field, name: 'a' })) }).success, false);
    const file = resultSourceFile('run-1', result);
    assert.equal(file.name, resultSourceName('run-1'));
    assert.deepEqual(
        (await file.text()).split('\n').map(line => JSON.parse(line)),
        result.rows,
    );
});
for (const format of ['csv', 'json', 'sqlite', 'duckdb'] as const) {
    test('publish ' + format + ' without replacing existing files', async t => {
        const dir = await mkdtemp(join(tmpdir(), 'app-result-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const file = join(dir, 'data.' + format);
        const data = resultFileSchema.parse({ ...input, format, fields: format === 'csv' || format === 'json' ? [] : input.fields });
        await saveResultFile(file, data, signal);
        await assert.rejects(saveResultFile(file, { ...data, result: { ...result, rows: result.rows.slice(1) } }, signal), { code: 'EEXIST' });
        const sql = 'SELECT * FROM "select ""test""" ORDER BY ratio DESC';
        if (format === 'sqlite') {
            const db = new Database(file, { readonly: true });
            try {
                assert.deepEqual(db.prepare(sql).raw().all(), [
                    [result.rows[0].title, 42, 1.5, 1],
                    ['two', null, -1.5, 0],
                ]);
            } finally {
                db.close();
            }
        } else if (format === 'duckdb') {
            const db = await DuckDBInstance.create(file);
            const conn = await db.connect();
            try {
                assert.deepEqual((await conn.runAndReadAll(sql)).getRows(), [
                    [result.rows[0].title, BigInt(42), 1.5, true],
                    ['two', null, -1.5, false],
                ]);
            } finally {
                conn.closeSync();
                db.closeSync();
            }
        } else if (format === 'json') assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), result.rows);
        else assert.match(await readFile(file, 'utf8'), /"'=1,""中文""\n"/);
        assert.deepEqual(await readdir(dir), ['data.' + format]);
    });
}
test('type errors and cancellation leave no partial database', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'app-result-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'data.sqlite');
    await assert.rejects(saveResultFile(file, { ...input, result: { ...result, rows: [{ score: 'hello' }] } }, signal), /INVALID_RESULT_TYPE/);
    await assert.rejects(saveResultFile(file, input, AbortSignal.abort()), { name: 'AbortError' });
    assert.deepEqual(await readdir(dir), []);
});
