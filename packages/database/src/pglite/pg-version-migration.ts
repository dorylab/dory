import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { PGlite as Pg17 } from 'pglite-pg17';

import { CURRENT_PG_VERSION, readPgVersion } from './pg-version';
import { runPgliteMigrations } from './run-migrations';

// pg_dump 19 speaks the PG17 wire protocol. Its published declaration names the
// concrete PG19 class, but these are the only engine capabilities it consumes.
type DumpConnection = Pick<PGlite, 'query' | 'exec' | 'execProtocolRawStream'> & { Module: Pick<PGlite['Module'], 'FS'> };
declare module '@electric-sql/pglite-tools/pg_dump' {
    function pgDump(options: { pg: DumpConnection }): Promise<File>;
}

async function inventory(db: Pg17 | PGlite) {
    await db.exec("SET TIME ZONE 'UTC'");
    const relations = await db.query<{ name: string; kind: string }>(`
        SELECT format('%I.%I', n.nspname, c.relname) AS name, c.relkind AS kind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
          AND c.relkind IN ('r', 'p', 'S') ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
    `);
    const contents = [];
    for (const { name, kind } of relations.rows) {
        const fields = kind === 'S' ? 'last_value::text, is_called' : `count(*)::text, sum(('x' || left(md5(to_jsonb(r)::text), 16))::bit(64)::bigint)::text AS checksum`;
        contents.push([name, kind, (await db.query(`SELECT ${fields} FROM ${name} AS r`)).rows]);
    }
    const journal = relations.rows.some(row => row.name === 'drizzle.drizzle_migrations') ? (await db.query('SELECT * FROM drizzle.drizzle_migrations ORDER BY id')).rows : [];
    return { contents, journal };
}

async function restorePg17(dataDir: string, workDir: string) {
    const { PGlite: Legacy } = await import('pglite-pg17');
    const { pgDump } = await import('@electric-sql/pglite-tools/pg_dump');
    const copyDir = path.join(workDir, 'copy');
    const stagedDir = path.join(workDir, 'restored');
    await fs.rm(copyDir, { recursive: true, force: true });
    await fs.rm(stagedDir, { recursive: true, force: true });
    await fs.cp(dataDir, copyDir, { recursive: true, errorOnExist: true, force: false });
    const source = await Legacy.create(copyDir);
    let dump: File;
    let before: Awaited<ReturnType<typeof inventory>>;
    try {
        before = await inventory(source);
        dump = await pgDump({ pg: source });
    } finally {
        await source.close();
    }

    const restored = await PGlite.create(stagedDir);
    try {
        await restored.exec(await dump.text());
        await restored.exec('RESET ALL');
        if (!isDeepStrictEqual(before, await inventory(restored))) {
            throw new Error(`PGlite restore verification failed. Original workspace: ${dataDir}`);
        }
        await runPgliteMigrations(drizzle(restored));
    } finally {
        await restored.close();
    }
    await fs.rm(copyDir, { recursive: true });
}

async function exists(file: string) {
    try {
        await fs.access(file);
        return true;
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
        throw error;
    }
}

async function resolveUpgradeDirectory(directory: string): Promise<string> {
    const absolute = path.resolve(/* turbopackIgnore: true */ directory);
    try {
        return await fs.realpath(absolute);
    } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    // A configured symlink can briefly dangle between the two cutover renames.
    // Its journal and backup live next to the physical directory.
    let target: string;
    try {
        target = await fs.readlink(absolute);
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return absolute;
        throw error;
    }
    return resolveUpgradeDirectory(path.resolve(/* turbopackIgnore: true */ path.dirname(absolute), target));
}

// The marker is published before work begins. The original directory is moved
// only after restore, verification, application migrations and a clean close.
export async function ensurePgliteVersion(directory: string) {
    const dataDir = await resolveUpgradeDirectory(directory);
    const marker = `${dataDir}.pg19-upgrade`;
    const version = await readPgVersion(dataDir);
    if ((version === null || version === CURRENT_PG_VERSION) && !(await exists(marker))) return;
    if (version !== null && version !== 17 && version !== CURRENT_PG_VERSION) {
        throw new Error(`Unsupported PostgreSQL ${version} data directory at ${dataDir}. The original workspace is preserved.`);
    }

    // SQLite releases the file lock even if this process dies during a rename.
    const { default: Database } = await import('better-sqlite3');
    const lock = new Database(`${dataDir}.pg-upgrade.lock`, { timeout: 0 });
    try {
        lock.exec('BEGIN EXCLUSIVE');
        let current = await readPgVersion(dataDir);
        if (!(await exists(marker))) {
            if (current === CURRENT_PG_VERSION || current === null) return;
            if (current !== 17) throw new Error(`Expected a PG17 workspace at ${dataDir}`);
            const tmp = `${marker}.${randomUUID()}.tmp`;
            await fs.writeFile(tmp, randomUUID(), { flag: 'wx', mode: 0o600 });
            await fs.rename(tmp, marker);
        }
        const id = await fs.readFile(marker, 'utf8');
        if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new Error(`Invalid upgrade marker: ${marker}`);
        const work = `${dataDir}.pg19-stage-${id}`;
        const backup = `${dataDir}.pg17-backup-${id}`;
        if (current === 17) {
            await fs.mkdir(work, { recursive: true, mode: 0o700 });
            await restorePg17(dataDir, work);
            if (await exists(backup)) throw new Error(`Backup already exists: ${backup}`);
            await fs.rename(dataDir, backup);
            current = null;
        }
        if (current === null) {
            const staged = path.join(work, 'restored');
            if ((await readPgVersion(backup)) !== 17 || (await readPgVersion(staged)) !== CURRENT_PG_VERSION) {
                throw new Error(`Incomplete PGlite upgrade. Original workspace backup: ${backup}`);
            }
            await fs.rename(staged, dataDir);
        }
        await fs.rm(work, { recursive: true, force: true });
        await fs.unlink(marker);
        console.info('[PGlite upgrade] Upgraded to PostgreSQL 19. Original workspace:', backup);
    } finally {
        lock.close();
    }
}
