// Offline maintenance only. Stop Desktop / the single App Host and the paired
// CLI first: in-flight calls and pairing grants exist only in those processes.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { retiredAppIds, resetPrivateAppRows } from '../packages/database/src/postgres/impl/apps/reset.ts';

const scoped = id => retiredAppIds.includes(id);
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const stat = file =>
    lstat(file).catch(err => {
        if (err.code !== 'ENOENT') throw err;
    });
async function safe(file) {
    const item = await stat(file);
    if (!item) return false;
    if (item.isSymbolicLink() || (await realpath(file)) !== file || (!item.isDirectory() && (!item.isFile() || item.nlink !== 1))) throw Error('UNSAFE_PATH');
    return true;
}
async function children(dir, pattern) {
    return (await safe(dir)) ? (await readdir(dir)).filter(item => pattern.test(item)).map(item => join(dir, item)) : [];
}
async function replace(path, data) {
    if (!(await safe(path))) throw Error('FILE_CHANGED');
    const temp = path + '.' + randomUUID();
    await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
}
export async function resetApps({ root, db, projects = [], environment, apply, offline, identity = '' }) {
    if (!['test', 'real'].includes(environment) || !root) throw Error('REQUIRE_EXPLICIT_SCOPE');
    root = resolve(root);
    if (!(await safe(root)) || !dirname(root) || dirname(root) === root) throw Error('INVALID_APPS_ROOT');
    if (apply && (!offline || (await stat(join(root, '../../SingletonLock'))))) throw Error('HOST_MUST_BE_STOPPED');
    let lock;
    try {
        const writer = join(root, 'run/writer.sqlite');
        if (apply && (await safe(writer))) {
            const { DatabaseSync } = await import('node:sqlite');
            lock = new DatabaseSync(writer);
            lock.exec('BEGIN EXCLUSIVE');
        }
        const disable = [],
            clean = [],
            names = [];
        const remove = async dir => {
            if (!(await safe(dir))) return;
            names.push(dir);
            clean.push(async () => {
                if (await safe(dir)) await rm(dir, { recursive: true, force: true });
            });
        };
        for (const base of [root, ...(await children(join(root, 'profiles'), /^[a-f0-9]{64}$/))]) {
            const file = join(base, 'registry.json');
            if (await safe(file)) {
                const registry = await read(file);
                const removed = registry.apps.filter(row => scoped(row.id));
                if (removed.length) {
                    names.push(file);
                    disable.push(() => replace(file, { ...registry, apps: registry.apps.map(row => (scoped(row.id) ? { ...row, enabled: false } : row)) }));
                    clean.push(() => replace(file, { ...registry, apps: registry.apps.filter(row => !scoped(row.id)) }));
                }
            }
            for (const id of retiredAppIds) {
                const installed = join(base, 'installed', id);
                for (const version of await children(installed, /.+/)) {
                    const manifest = join(version, 'dory.manifest.json');
                    if (!(await safe(manifest))) throw Error('UNRECOGNIZED_INSTALL');
                    const data = await read(manifest);
                    if (data.id !== id || data.schemaVersion !== 1) throw Error('NOT_A_LEGACY_INSTALL');
                }
                await remove(installed);
                await remove(join(base, 'cache', id));
            }
            for (const dir of await children(join(base, 'staging'), /^install-[A-Za-z0-9]+$/)) {
                const file = join(dir, 'app/dory.manifest.json');
                if (!(await safe(file))) continue;
                const data = await read(file);
                if (scoped(data.id) && data.schemaVersion === 1) await remove(dir);
            }
        }
        let connections = 0;
        for (const profile of await children(join(root, 'connections'), /^[a-f0-9]{64}$/)) {
            for (const file of await children(profile, /^[a-f0-9]{64}\.json$/)) {
                if (!(await safe(file))) continue;
                const store = await read(file);
                const removed = store.connections.filter(row => scoped(row.connection.appId));
                if (!removed.length) continue;
                names.push(file);
                connections += removed.length;
                store.connections = store.connections.filter(row => !scoped(row.connection.appId));
                for (const row of removed) if (!store.connections.some(other => other.configRef === row.configRef)) delete store.directories[row.configRef];
                // Directory values are never resolved, traversed or used as deletion paths.
                clean.push(() => replace(file, store));
            }
        }
        for (const project of projects) {
            const folder = resolve(project);
            const file = join(folder, 'dory.manifest.json');
            if (!(await safe(file))) throw Error('INVALID_PROJECT');
            const data = await read(file);
            if (!scoped(data.id) || data.schemaVersion !== 1) throw Error('NOT_A_LEGACY_PROJECT');
            await remove(join(folder, '.dory/cache'));
        }
        const rows = db ? await resetPrivateAppRows(db) : {};
        const digest = createHash('sha256')
            .update(JSON.stringify([environment, identity, root, names.sort(), connections, rows]))
            .digest('hex');
        const plan = { environment, apps: retiredAppIds, connections, files: names.length, rows, confirmation: digest };
        if (!apply) return { ...plan, applied: false };
        if (apply !== digest) throw Error('PREVIEW_CHANGED');
        for (const run of disable) await run();
        if (db) await resetPrivateAppRows(db, true);
        for (const run of clean) await run();
        return { ...plan, applied: true };
    } finally {
        lock?.close();
    }
}

if (import.meta.main) {
    const arg = { type: 'string' };
    const { values } = parseArgs({
        options: { root: arg, environment: arg, apply: arg, offline: { type: 'boolean' }, pglite: arg, postgres: { type: 'boolean' }, project: { ...arg, multiple: true } },
    });
    let pool, local;
    try {
        if (values.postgres && values.pglite) throw Error('SELECT_ONE_DATABASE');
        if (values.pglite && (!values.offline || !(await safe(join(resolve(values.pglite), 'PG_VERSION'))))) throw Error('REQUIRE_STOPPED_PGLITE');
        if (values.postgres && !process.env.DORY_RESET_POSTGRES_URL) throw Error('REQUIRE_RESET_DATABASE');
        if (values.postgres) pool = new pg.Pool({ connectionString: process.env.DORY_RESET_POSTGRES_URL });
        if (values.pglite) local = new PGlite(resolve(values.pglite));
        const db = local ? drizzle(local) : pool ? postgres(pool) : undefined;
        console.log(
            JSON.stringify(await resetApps({ ...values, projects: values.project, identity: values.pglite ?? (pool ? process.env.DORY_RESET_POSTGRES_URL : ''), db }), null, 2),
        );
    } catch (error) {
        console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'RESET_FAILED');
        process.exitCode = 1;
    } finally {
        await local?.close();
        await pool?.end();
    }
}
