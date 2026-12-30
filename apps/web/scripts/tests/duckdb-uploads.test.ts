import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { eq, sql } from 'drizzle-orm';
import type { FileUploadPreview } from '@dory/shared/types/local-files';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('Web browser uploads, scoped queries and atomic replacement', async t => {
    const root = await mkdtemp(join(tmpdir(), 'dory-upload-'));
    const saved = { ...process.env };
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(root, 'db');
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = join(root, 'files');
    process.env.DORY_IMPORT_TEMP_DIR = join(root, 'staging');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(root, 'artifacts');
    delete process.env.DATABASE_URL;
    const { bootstrapDoryRuntime, shutdownDoryRuntime } = await import('@dory/server-core/runtime');
    const { destroyDriverPool } = await import('@dory/drivers/core');
    const pools: string[] = [];
    t.after(async () => {
        for (const id of pools) await destroyDriverPool(id);
        await shutdownDoryRuntime();
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await rm(root, { recursive: true, force: true });
    });
    const { db, identity } = await bootstrapDoryRuntime({ profile: 'headless', userDataDir: root });
    process.env.DORY_RUNTIME = 'web';
    const { getClient } = await import('@dory/database/postgres/client');
    const { user, organizations, organizationMembers, roleSourcePolicies } = await import('@dory/database/postgres/schemas');
    const client = await getClient();
    const { organizationId } = identity;
    // The headless bootstrap owner is anonymous. Model a registered Web owner.
    await client.update(user).set({ isAnonymous: false }).where(eq(user.id, identity.userId));
    for (const userId of ['alice', 'bob']) {
        await client.insert(user).values({ id: userId, name: userId, email: userId + '@test.invalid' });
        await client.insert(organizationMembers).values({ userId, organizationId, role: 'member', status: 'active' });
    }
    const owner = { db, ...identity };
    const alice = { db, organizationId, userId: 'alice' };
    const bob = { ...alice, userId: 'bob' };
    const { previewUpload, commitUpload, uploadState, lockUpload, cancelUpload } = await import('@/lib/local-files/uploads');
    const { cleanUploads } = await import('@/lib/local-files/upload-cleanup');
    const { ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
    const { matchingLocalFiles } = await import('@/lib/local-files/service');
    function preview(contents: string | Buffer, connectionId?: string, fileName = 'orders.csv') {
        return previewUpload(alice, { fileName, connectionId, body: Readable.from([contents]), signal: new AbortController().signal });
    }
    function input(p: FileUploadPreview) {
        return { uploadId: p.uploadId, name: 'orders', selection: [{ index: 0, name: p.tables[0].relationName }] };
    }
    const temp = join(root, 'staging', 'local-file-uploads');
    const csv = 'item,qty\nbook,2\n';
    await t.test('shared Demo and anonymous accounts cannot stage or publish, even with an owner role', async () => {
        const attempt = () => previewUpload(owner, { fileName: 'test.csv', body: Readable.from([csv]), signal: new AbortController().signal });
        const [account] = await client.select({ email: user.email }).from(user).where(eq(user.id, owner.userId));
        for (const changes of [{ isAnonymous: true }, { email: 'Demo@GetDory.dev' }, { email: 'demo@example.com' }, { email: 'demo@dory.local' }]) {
            const pending = await attempt();
            await client.update(user).set(changes).where(eq(user.id, owner.userId));
            try {
                await assert.rejects(attempt(), { code: 403 });
                await assert.rejects(commitUpload(owner, input(pending)), { code: 403 });
                assert.deepEqual(await readdir(temp), []);
            } finally {
                await client.update(user).set({ email: account.email, isAnonymous: false }).where(eq(user.id, owner.userId));
            }
        }
    });
    const staged = await preview(csv);
    await assert.rejects(commitUpload(bob, input(staged)), { code: 403 });
    await assert.rejects(commitUpload({ ...alice, organizationId: 'other' }, input(staged)), { code: 403 });
    await assert.rejects(cancelUpload(bob, staged.uploadId), { code: 403 });
    const first = await commitUpload(alice, input(staged));
    const id = first.connectionId;
    pools.push(id);
    assert.deepEqual(await readdir(temp), []);
    const open = () => ensureConnectionPoolForUser('alice', organizationId, id);
    const rows = async () => (await (await open()).entry.instance.query('SELECT item FROM data')).rows;
    assert.deepEqual(await rows(), [{ item: 'book' }]);
    await t.test('mixed files share one restricted snapshot and cannot be replaced by a single upload', async () => {
        const orders = await preview(csv);
        const items = await preview('[{"item":"book","category":"reading"}]', undefined, 'items.json');
        const files = [
            { uploadId: orders.uploadId, tableName: 'orders' },
            { uploadId: items.uploadId, tableName: 'items' },
        ];
        await assert.rejects(commitUpload(bob, { name: 'mixed', files }), { code: 403 });
        const result = await commitUpload(alice, { name: 'mixed', files });
        pools.push(result.connectionId);
        const { entry } = await ensureConnectionPoolForUser('alice', organizationId, result.connectionId);
        assert.deepEqual((await entry.instance.query('SELECT category FROM orders JOIN items USING (item)')).rows, [{ category: 'reading' }]);
        await assert.rejects(ensureConnectionPoolForUser('bob', organizationId, result.connectionId), { code: 403 });
        await assert.rejects(preview(csv, result.connectionId), { code: 403 });
        await assert.rejects(commitUpload(alice, { name: 'mixed', files }), { code: 409 });
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('invalid second file leaves no grouped connection or staged files', async () => {
        const before = await db.connections.list(organizationId);
        const valid = await preview(csv);
        const invalid = await preview('not a parquet file', undefined, 'invalid.parquet');
        const files = [
            { uploadId: valid.uploadId, tableName: 'sales' },
            { uploadId: invalid.uploadId, tableName: 'products' },
        ];
        await assert.rejects(commitUpload(alice, { name: 'broken batch', files }));
        assert.equal((await db.connections.list(organizationId)).length, before.length);
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('workbook sheets keep their own prefixed tables in mixed imports', async () => {
        const workbook = await readFile(new URL('../../../../test-fixtures/open-files/dory-open-files-test.xlsx', import.meta.url));
        const excel = await preview(workbook, undefined, 'sales.xlsx');
        const files = [
            { uploadId: excel.uploadId, tableName: 'sales' },
            { uploadId: (await preview(csv)).uploadId, tableName: 'sales_orders' },
        ];
        const group = await commitUpload(alice, { name: 'workbook group', files });
        pools.push(group.connectionId);
        const { source } = await db.localFiles.uploadTarget(organizationId, 'alice', group.connectionId);
        assert.equal(source.tables.length, excel.tables.length + 1);
        assert.equal(source.tables[0].relationName, 'sales_orders');
        assert.equal(source.tables.at(-1)?.relationName, 'sales_orders_2');
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('a grouped import cannot consume a replacement ticket to create a new source', async () => {
        const files = [
            { uploadId: (await preview(csv)).uploadId, tableName: 'one' },
            { uploadId: (await preview(csv, id)).uploadId, tableName: 'two' },
        ];
        await assert.rejects(commitUpload(alice, { name: 'invalid', files }), { code: 403 });
        assert.deepEqual(await rows(), [{ item: 'book' }]);
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('a pending replacement is denied if the uploader becomes a guest', async () => {
        const pending = await preview('item,qty\nnew,3\n', id);
        await client.update(user).set({ isAnonymous: true }).where(eq(user.id, 'alice'));
        try {
            await assert.rejects(preview(csv, id), { code: 403 });
            await assert.rejects(commitUpload(alice, input(pending)), { code: 403 });
        } finally {
            await client.update(user).set({ isAnonymous: false }).where(eq(user.id, 'alice'));
        }
        assert.deepEqual(await rows(), [{ item: 'book' }]);
    });
    await t.test('a header-only version cannot clear a populated table even with identical column types', async () => {
        const original = await commitUpload(alice, { ...input(await preview('item,color\napple,red\npear,green\n')), name: 'fruit' });
        const target = original.connectionId;
        pools.push(target);
        const before = await db.localFiles.uploadTarget(organizationId, 'alice', target);
        const empty = await preview('item,color\n', target);
        await assert.rejects(commitUpload(alice, input(empty)), { code: 409, message: /empty table/i });
        const after = await db.localFiles.uploadTarget(organizationId, 'alice', target);
        assert.deepEqual(after.source, before.source);
        assert.deepEqual(await readdir(join(root, 'files', organizationId, 'datasets', target, 'versions')), [before.source.revision]);
        const { entry } = await ensureConnectionPoolForUser('alice', organizationId, target);
        assert.deepEqual((await entry.instance.query('SELECT item FROM data ORDER BY item')).rows, [{ item: 'apple' }, { item: 'pear' }]);
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('startup cleanup removes expired previews and abandoned imports without a new upload', async () => {
        const valid = await preview(csv);
        const expired = await preview(csv);
        const record = join(temp, expired.uploadId, 'ticket.json');
        await writeFile(record, JSON.stringify({ ...JSON.parse(await readFile(record, 'utf8')), expiresAt: Date.now() - 1 }));
        const claimed = async () => {
            const dir = join(temp, (await preview(csv)).uploadId);
            await rename(dir, dir + '.processing');
            return dir + '.processing';
        };
        const current = await claimed();
        const abandoned = await claimed();
        await utimes(abandoned, 1, 1);
        const interrupted = join(temp, (await preview(csv)).uploadId);
        await rm(join(interrupted, 'ticket.json'));
        await utimes(interrupted, 1, 1);
        process.env.DORY_RUNTIME = 'desktop';
        try {
            await cleanUploads(db);
            assert.ok((await readdir(temp)).includes(expired.uploadId));
        } finally {
            process.env.DORY_RUNTIME = 'web';
        }
        await cleanUploads(db);
        assert.deepEqual((await readdir(temp)).sort(), [valid.uploadId, basename(current)].sort());
        await cancelUpload(alice, valid.uploadId);
        await rm(current, { recursive: true });
        assert.deepEqual(await rows(), [{ item: 'book' }]);
    });
    await t.test('organization cleanup reclaims only managed uploads, keeping server files and other teams intact', async () => {
        const team = 'another-team';
        await client.insert(organizations).values({ id: team, name: 'Another team', ownerUserId: owner.userId });
        await client.insert(organizationMembers).values({ userId: owner.userId, organizationId: team, role: 'owner', status: 'active' });
        const ctx = { ...owner, organizationId: team };
        const stage = () => previewUpload(ctx, { fileName: 'test.csv', body: Readable.from([csv]), signal: new AbortController().signal });
        const result = await commitUpload(ctx, input(await stage()));
        const pending = await stage();
        const keep = await preview(csv);
        const { path } = await db.localFiles.uploadTarget(team, owner.userId, result.connectionId);
        assert.ok(path);
        const serverFiles = join(root, 'files', team, 'files');
        await mkdir(serverFiles);
        await writeFile(join(serverFiles, 'original.csv'), csv);
        await cleanUploads(db);
        assert.ok((await readFile(path)).length);
        assert.equal(await db.organizations.deleteOwnedOrganization(team, owner.userId), true);
        // A later sweep can still find these rows if the process exited after deletion.
        assert.deepEqual(
            (await db.localFiles.deletedOrganizationUploads()).map(row => row.connectionId),
            [result.connectionId],
        );
        await cleanUploads(db, team);
        assert.deepEqual(await db.localFiles.deletedOrganizationUploads(), []);
        await assert.rejects(readFile(path), { code: 'ENOENT' });
        assert.equal(await db.connections.getById(team, result.connectionId), null);
        await assert.rejects(cancelUpload(ctx, pending.uploadId), { code: 409 });
        assert.equal(await readFile(join(serverFiles, 'original.csv'), 'utf8'), csv);
        await cancelUpload(alice, keep.uploadId);
        assert.deepEqual(await rows(), [{ item: 'book' }]);
    });
    await t.test('scope includes only the uploader and supports saved history', async () => {
        await assert.rejects(commitUpload(alice, input(staged)), { code: 409 });
        await assert.rejects(ensureConnectionPoolForUser('bob', organizationId, id), { code: 403 });
        await assert.rejects(uploadState(bob, id), { code: 403 });
        await assert.rejects(matchingLocalFiles(alice, '/unknown.csv'), { code: 403 });
        assert.equal((await db.organizations.resolveAccess(organizationId, 'alice'))?.sourceScope?.write.includes(id), false);
        assert.ok((await db.connections.list(organizationId)).some(row => row.connection.id === id));
        const testHistory = await client.execute(
            sql`select dory_history_visible(${organizationId},'alice',array[${id}::text]) as mine, dory_history_visible(${organizationId},'bob',array[${id}::text]) as theirs, dory_history_visible(${organizationId},'alice',array[${id}::text,'other']) as mixed`,
        );
        assert.deepEqual(testHistory.rows[0], { mine: true, theirs: false, mixed: false });
        const pool = (await open()).entry.instance;
        await assert.rejects(pool.command('DELETE FROM data'), /read.only/i);
        await assert.rejects(pool.query("SELECT * FROM read_csv('unavailable.csv')"), /permission|disabled/i);
    });
    await t.test('replacement retains the connection and blocks stale and incompatible files', async () => {
        const stale = await preview(csv, id);
        const next = await preview('item,qty,price\npen,3,50\n', id);
        assert.deepEqual(next.addedColumns, ['data.price']);
        assert.equal((await commitUpload(alice, input(next))).connectionId, id);
        await assert.rejects(commitUpload(alice, input(stale)), { code: 409 });
        await assert.rejects(preview('item,qty\nbag,new\n', id), /qty.*price/);
        assert.deepEqual(await rows(), [{ item: 'pen' }]);
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('aborts, size failures and a failed metadata commit preserve the active version', async child => {
        const current = await db.localFiles.uploadTarget(organizationId, 'alice', id);
        const replacement = () => preview('item,qty,price\npaper,6,20\n', id);
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(commitUpload(alice, input(await replacement()), controller.signal), { name: 'AbortError' });
        process.env.DORY_IMPORT_MAX_MATERIALIZED_BYTES = '4';
        try {
            await assert.rejects(commitUpload(alice, input(await replacement())), { code: 413 });
        } finally {
            delete process.env.DORY_IMPORT_MAX_MATERIALIZED_BYTES;
        }
        const failure = child.mock.method(db.localFiles, 'publishUpload', async () => {
            throw new Error('metadata unavailable');
        });
        await assert.rejects(commitUpload(alice, input(await replacement())), /metadata unavailable/);
        failure.mock.restore();
        assert.deepEqual(await readdir(join(root, 'files', organizationId, 'datasets', id, 'versions')), [current.source.revision]);
        assert.deepEqual(await readdir(temp), []);
        assert.deepEqual(await rows(), [{ item: 'pen' }]);
    });
    await t.test('read-only before publication, membership and role changes are enforced', async () => {
        const pending = await preview('item,qty,price\nchair,7,18\n', id);
        const state = await uploadState(owner, id);
        await assert.rejects(lockUpload(alice, id, state.generation, true), { code: 403 });
        const locked = await lockUpload(owner, id, state.generation, true);
        await assert.rejects(commitUpload(alice, input(pending)), { code: 403 });
        await assert.rejects(preview(csv, id), { code: 403 });
        await lockUpload(owner, id, locked.generation, false);
        const policy = { mode: 'rules' as const, rules: [{ connectionIds: [id], level: 'read' as const, environments: [], tagIds: [] }] };
        await client
            .insert(roleSourcePolicies)
            .values({ organizationId, role: 'member', policy })
            .onConflictDoUpdate({ target: [roleSourcePolicies.organizationId, roleSourcePolicies.role], set: { policy } });
        await assert.rejects(preview(csv, id), { code: 403 });
        await client.delete(roleSourcePolicies).where(eq(roleSourcePolicies.role, 'member'));
        assert.deepEqual(await rows(), [{ item: 'pen' }]);
    });
    await t.test('same name is independent, cancellation and size failures clean up', async () => {
        const another = await commitUpload(alice, input(await preview(csv)));
        pools.push(another.connectionId);
        assert.notEqual(another.connectionId, id);
        assert.equal((await db.connections.getById(organizationId, another.connectionId))?.connection.name, 'orders (2)');
        const { connectionDeleteAction } = await import('@/lib/actions/server/domains/connection/delete');
        const removed = await db.localFiles.uploadTarget(organizationId, 'alice', another.connectionId);
        assert.ok(removed.path);
        const context = { organizationId, services: { db } } as Parameters<typeof connectionDeleteAction.handler>[0];
        await connectionDeleteAction.handler(context, { id: another.connectionId });
        await assert.rejects(readFile(removed.path), { code: 'ENOENT' });
        await assert.rejects(uploadState(owner, another.connectionId), { code: 403 });
        assert.deepEqual(await rows(), [{ item: 'pen' }]);
        await cancelUpload(alice, (await preview(csv)).uploadId);
        process.env.DORY_IMPORT_MAX_FILE_BYTES = '4';
        try {
            await assert.rejects(preview(csv), { code: 413 });
        } finally {
            delete process.env.DORY_IMPORT_MAX_FILE_BYTES;
        }
        assert.deepEqual(await readdir(temp), []);
    });
    await t.test('Excel only publishes selected sheets', async () => {
        const xlsx = await readFile(new URL('../../../../test-fixtures/open-files/dory-open-files-test.xlsx', import.meta.url));
        const p = await preview(xlsx, undefined, 'sales.xlsx');
        assert.ok(p.tables.length > 1);
        const result = await commitUpload(alice, input(p));
        pools.push(result.connectionId);
        const info = await db.localFiles.uploadTarget(organizationId, 'alice', result.connectionId);
        assert.equal(info.source.tables.length, 1);
        assert.equal(info.source.tables[0].columns[0].name, 'order_id');
        const noHeader = await preview(xlsx, undefined, 'headers.xlsx');
        const raw = await commitUpload(alice, { ...input(noHeader), name: 'headerless', excelHeader: false });
        pools.push(raw.connectionId);
        const rawRows = await ensureConnectionPoolForUser('alice', organizationId, raw.connectionId);
        const firstRow = await rawRows.entry.instance.query('SELECT * FROM orders LIMIT 1');
        assert.ok(Object.values(firstRow.rows[0] as Record<string, unknown>).includes('order_id'));
        const nextRaw = await preview(xlsx, raw.connectionId, 'headers.xlsx');
        assert.equal(nextRaw.excelHeader, false);
        await cancelUpload(alice, nextRaw.uploadId);
        const openSheet = await ensureConnectionPoolForUser('alice', organizationId, result.connectionId);
        assert.equal((await openSheet.entry.instance.query('SHOW TABLES')).rows.length, 1);
        const update = await preview(xlsx, result.connectionId, 'renamed.xlsx');
        assert.equal(update.tables[0].required, true);
        assert.equal(update.tables[1].required, false);
        await commitUpload(alice, {
            ...input(update),
            selection: [
                { index: 0, name: result.tableName },
                { index: 1, name: 'clients' },
            ],
        });
        const partial = await preview(xlsx, result.connectionId, 'renamed.xlsx');
        assert.equal(partial.tables[1].relationName, 'clients');
        await assert.rejects(commitUpload(alice, input(partial)), /clients/);
        await assert.rejects(preview(csv, result.connectionId), /Missing sheets/);
        const intact = await ensureConnectionPoolForUser('alice', organizationId, result.connectionId);
        assert.equal((await intact.entry.instance.query('SHOW TABLES')).rows.length, 2);
        assert.deepEqual(await readdir(temp), []);
    });
    await client.delete(organizationMembers).where(eq(organizationMembers.userId, 'alice'));
    await client.insert(organizationMembers).values({ userId: 'alice', organizationId, role: 'member', status: 'active' });
    await assert.rejects(open(), { code: 403 });
    await assert.rejects(preview(csv, id), { code: 403 });
});
