// Run after yarn electron:compile. Supply an optional path to an unpacked Studio project with its generated fixtures.
// yarn workspace dory exec electron ../../scripts/acceptance/app-runtime-smoke.mjs /path/to/lancedb-studio
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';

import { DriverRuntime } from '../../apps/electron/dist-electron/main/apps/runtime/index.js';

const temp = await mkdtemp(join(tmpdir(), 'dory-drivers-'));
app.setPath('userData', temp);
app.dock?.hide();
const exits = [];
const runtime = new DriverRuntime((id, reason) => exits.push([id, reason]));
const read = async root => JSON.parse(await readFile(join(root, 'dory.manifest.json'), 'utf8'));
const memory = fileURLToPath(new URL('../../tests/fixtures/apps/memory/', import.meta.url));
const manifest = await read(memory);
const scan = (session, params = {}) => runtime.call(session, 'scan', { method: 'scan', params: { table: 'notes', ...params } });
const invoke = (session, method, args = {}) => runtime.call(session, 'invoke', { method: 'invoke', params: { method, args } });

async function testSessions() {
    const a = join(temp, 'one');
    const b = join(temp, 'two');
    await mkdir(a);
    await mkdir(b);
    await runtime.health(memory, manifest);
    await runtime.test(memory, manifest, a);
    await assert.rejects(runtime.test(memory, manifest, join(temp, 'missing')), { message: 'DIRECTORY_NOT_FOUND' });
    await Promise.all([runtime.open(memory, manifest, a, 'A'), runtime.open(memory, manifest, b, 'B')]);
    const [one, two] = await Promise.all([scan('A'), scan('B')]);
    assert.equal(one.rows[0].id, 'one-1');
    assert.equal(two.rows[0].id, 'two-1');
    assert.equal(two.rows.length, 50);
    assert.deepEqual((await scan('B', { offset: 50, limit: 2, columns: ['id'] })).rows, [{ id: 'two-51' }, { id: 'two-52' }]);
    assert.equal(await invoke('A', 'countPinned'), 25);
    await assert.rejects(invoke('A', 'unknown'), { message: 'FORBIDDEN' });
    await assert.rejects(scan('A', { limit: 201 }), { message: 'INVALID_REQUEST' });
    await assert.rejects(scan('A', { table: 'bad' }), { message: 'DRIVER_ERROR' });
    await runtime.close('A');
    await assert.rejects(scan('A'), { message: 'SESSION_CLOSED' });
    assert.equal((await scan('B')).rows[0].id, 'two-1');
    await runtime.stop(manifest.id);
    assert.deepEqual(exits, [['B', 'DRIVER_STOPPED']]);
    console.log('Passed session isolation, projection, permissions, redaction and shutdown');
}

async function testFaults() {
    const root = join(temp, 'faults');
    await mkdir(join(root, 'driver'), { recursive: true });
    await symlink(join(memory, manifest.driver.entry), join(root, 'driver/link.cjs'));
    const fixture = structuredClone(manifest);
    fixture.driver.entry = 'driver/link.cjs';
    await assert.rejects(runtime.health(root, fixture), { message: 'DRIVER_UNAVAILABLE' });
    fixture.driver.entry = 'driver/index.cjs';
    const entry = join(root, fixture.driver.entry);
    await writeFile(entry, 'module.exports = { hello:()=>({protocolVersion:2}), test(){}, open(){} }');
    await assert.rejects(runtime.health(root, fixture), { message: 'DRIVER_INCOMPATIBLE' });
    process.env.DORY_DRIVER_SMOKE_SECRET = 'should not be inherited';
    fixture.driver.methods = ['env', 'crash', 'huge', 'slow', 'fail', 'inactive'];
    await writeFile(
        entry,
        `
        const features = { capabilities: [], methods: ['env', 'crash', 'huge', 'slow', 'fail', 'hidden'] };
        module.exports = {
            hello: () => ({ protocolVersion: 1, ...features, methods: [...features.methods, 'inactive'] }),
            test() {},
            open: () => ({
                capabilities: () => features,
                close() {},
                invoke({ method }, signal) {
                    if (method === 'env') return { secret: Boolean(process.env.DORY_DRIVER_SMOKE_SECRET), pid: process.pid };
                    if (method === 'crash') process.exit(2);
                    if (method === 'huge') return 'x'.repeat(4 * 1024 * 1024);
                    if (method === 'slow') return new Promise(resolve => signal.addEventListener('abort', () => resolve(null)));
                    if (method === 'fail') throw new Error('bad directory: /path/to/private/data');
                },
            })
        };
    `,
    );
    const open = id => runtime.open(root, fixture, temp, id);
    await Promise.all([open('X'), open('Y')]);
    const environment = await invoke('X', 'env');
    assert.equal(environment.secret, false);
    assert.notEqual(environment.pid, process.pid);
    assert.deepEqual(await invoke('Y', 'env'), environment);
    await assert.rejects(scan('X'), { message: 'FORBIDDEN' });
    await assert.rejects(invoke('X', 'hidden'), { message: 'FORBIDDEN' });
    await assert.rejects(invoke('X', 'inactive'), { message: 'FORBIDDEN' });
    await assert.rejects(invoke('X', 'huge'), { message: 'MESSAGE_TOO_LARGE' });
    await assert.rejects(invoke('X', 'env', { payload: 'x'.repeat(4 * 1024 * 1024) }), { message: 'MESSAGE_TOO_LARGE' });
    await assert.rejects(invoke('X', 'fail'), { message: 'DRIVER_ERROR' });
    const slow = invoke('X', 'slow');
    await assert.rejects(invoke('X', 'env'), { message: 'INVALID_REQUEST' });
    runtime.cancel('X', 'invoke');
    await assert.rejects(slow, { message: 'CANCELLED' });
    assert.deepEqual(await invoke('X', 'env'), environment);
    await assert.rejects(invoke('Y', 'crash'), { message: 'DRIVER_CRASHED' });
    assert.deepEqual(exits.slice(-2), [
        ['X', 'DRIVER_CRASHED'],
        ['Y', 'DRIVER_CRASHED'],
    ]);
    await open('Z');
    assert.notEqual((await invoke('Z', 'env')).pid, environment.pid);
    await runtime.close('Z');
    const opening = open('pending');
    await Promise.all([assert.rejects(opening, { message: 'CANCELLED' }), runtime.close('pending')]);
    await writeFile(
        entry,
        `
        module.exports = {
            hello: () => ({ protocolVersion: 1, capabilities: [], methods: [] }),
            test() {},
            open: () => ({ capabilities: () => ({ capabilities: [], methods: [] }), close: () => new Promise(() => {}) })
        };
    `,
    );
    await open('timeout');
    await assert.rejects(runtime.close('timeout'), { message: 'DRIVER_TIMEOUT' });
    console.log('Passed handshake, environment, payload limits, cancellation, timeout and crash recovery');
}

async function testExternal(project) {
    const root = join(project, '.dory/build');
    const external = await read(root);
    assert.equal(external.schemaVersion, 2);
    assert.equal(external.backend.abiVersion, 1);
    const database = join(project, 'fixtures/data');
    await runtime.health(root, external);
    await runtime.test(root, external, database);
    await runtime.open(root, external, database, 'external');
    const tables = await runtime.call('external', 'tables', { method: 'listTables', params: {} });
    assert.ok(tables.includes('products'));
    const page = await scan('external', { table: 'products' });
    assert.equal(page.rows.length, 50);
    assert.equal(page.rows[0].name, 'Product 001');
    const ids = page.rows.map(row => row.id);
    for (const offset of [50, 100]) {
        const part = await scan('external', { table: 'products', offset, columns: ['id'] });
        ids.push(...part.rows.map(row => row.id));
    }
    assert.deepEqual(
        ids,
        Array.from({ length: 123 }, (_, index) => index + 1),
    );
    const neighbors = await invoke('external', 'searchSimilar', { table: 'products', recordId: 1 });
    assert.deepEqual(
        neighbors.map(hit => hit.row.id),
        Array.from({ length: 10 }, (_, index) => index + 2),
    );
    assert.equal((await invoke('external', 'listVersions', { table: 'products' })).length, 2);
    await runtime.close('external');
    console.log('Passed external native driver');
}

app.whenReady().then(async () => {
    let status = 0;
    try {
        await testSessions();
        await testFaults();
        if (process.argv[2]) await testExternal(resolve(process.argv[2]));
    } catch (error) {
        console.error(error);
        status = 1;
    } finally {
        await runtime.stop();
        await rm(temp, { recursive: true, force: true });
        app.exit(status);
    }
});
