import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import Database from 'better-sqlite3';
import { PGlite as Pg17 } from 'pglite-pg17';

import { ensurePgliteVersion } from '../../src/pglite/pg-version-migration';

async function workspace(t: { after: (fn: () => Promise<void>) => void }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dory-pg-upgrade-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return path.join(dir, 'db');
}

test('a fresh directory is allowed and an unknown or damaged workspace is preserved', async t => {
    const dir = await workspace(t);
    await ensurePgliteVersion(dir);
    await mkdir(dir);
    await writeFile(path.join(dir, 'data'), 'user data');
    await assert.rejects(ensurePgliteVersion(dir), /Missing PG_VERSION/);
    for (const version of ['16', '18', '20', '17x']) {
        await writeFile(path.join(dir, 'PG_VERSION'), version);
        await assert.rejects(ensurePgliteVersion(dir), /Unsupported|Invalid PG_VERSION/);
        assert.equal(await readFile(path.join(dir, 'data'), 'utf8'), 'user data');
    }
});

test('concurrent upgrade and failed application migration both leave the original PG17 workspace usable', async t => {
    const dir = await workspace(t);
    const original = await Pg17.create(dir);
    // Conflict with the first application migration on the staged database.
    await original.exec('CREATE TABLE account (sentinel integer); INSERT INTO account VALUES (42)');
    await original.close();

    const lock = new Database(`${dir}.pg-upgrade.lock`);
    try {
        lock.exec('BEGIN EXCLUSIVE');
        await assert.rejects(ensurePgliteVersion(dir), { code: 'SQLITE_BUSY' });
    } finally {
        lock.close();
    }
    await assert.rejects(ensurePgliteVersion(dir), /Failed query/);
    assert.equal((await readFile(path.join(dir, 'PG_VERSION'), 'utf8')).trim(), '17');
    const stillOriginal = await Pg17.create(dir);
    try {
        assert.deepEqual((await stillOriginal.query('SELECT sentinel FROM account')).rows, [{ sentinel: 42 }]);
        await stillOriginal.exec('ALTER TABLE account RENAME TO original_account');
    } finally {
        await stillOriginal.close();
    }
    await ensurePgliteVersion(dir);
    assert.equal((await readFile(path.join(dir, 'PG_VERSION'), 'utf8')).trim(), '19');
});

test('restart finishes an interrupted directory switch and retains the PG17 backup', async t => {
    const dir = await workspace(t);
    const id = randomUUID();
    const work = `${dir}.pg19-stage-${id}`;
    const backup = `${dir}.pg17-backup-${id}`;
    await mkdir(work);
    const restored = await PGlite.create(path.join(work, 'restored'));
    await restored.exec('CREATE TABLE probe AS SELECT 42 AS answer');
    await restored.close();
    const old = await Pg17.create(dir);
    await old.close();
    await writeFile(`${dir}.pg19-upgrade`, id);
    const configured = path.join(path.dirname(dir), 'workspace-link');
    await symlink(dir, configured, 'junction');
    await rename(dir, backup);

    await ensurePgliteVersion(configured + path.sep);
    await ensurePgliteVersion(dir);
    const current = await PGlite.create(dir);
    try {
        assert.deepEqual((await current.query('SELECT answer FROM probe')).rows, [{ answer: 42 }]);
    } finally {
        await current.close();
    }
    assert.equal((await readFile(path.join(backup, 'PG_VERSION'), 'utf8')).trim(), '17');
    assert.ok(!(await readdir(path.dirname(dir))).includes(path.basename(work)));
});
