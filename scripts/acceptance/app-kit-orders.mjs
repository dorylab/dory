// Run after building App Host. Only install packages produced in the temporary directory.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizePluginResult, pluginCall, pluginInfo, runPluginCall } from '@dory/app-host/work-agent';
import { createAppService } from '../../packages/app-host/src/server/service.ts';
import { packKit } from '../pack-app-kit.mjs';
import { install } from './app-kit-explorer.mjs';

const root = join(import.meta.dirname, '../..');
const actor = { userId: 'tester', organizationId: 'scratch', loginId: 'kit-test' };
const target = process.platform === 'darwin' ? 'desktop' : 'server';
const bootstrap = join(root, 'apps/web/dist-scripts/app-host/driver.mjs');

export async function verifyOrders(project, base) {
    const { setup } = await import(pathToFileURL(join(project, 'tests/driver/fixture.ts')).href);
    const manifest = JSON.parse(await readFile(join(project, 'dory.manifest.json'), 'utf8'));
    const {
        apps: [entry],
    } = JSON.parse(await readFile(join(project, 'dist/catalog-entry.json'), 'utf8'));
    const archive = join(project, 'dist', basename(entry.url));
    const storage = await mkdtemp(join(base, 'orders-host-'));
    const after = [];
    try {
        const { api, stop } = await createAppService(
            storage,
            { url: 'https://example.test/catalog', publicKey: '' },
            bootstrap,
            async () => assert.fail('unexpected catalog request'),
            target,
        );
        after.push(stop);
        const source = await setup({ after: cleanup => after.push(cleanup) });
        await install(api, await readFile(archive), manifest);
        const connection = { id: 'app_' + randomUUID(), appId: manifest.id, driverId: manifest.driver.id, appName: manifest.name, name: 'Sales', configVersion: 1 };
        const { revision } = pluginInfo(connection, manifest, false);
        const pages = [];
        async function page({ method, args }) {
            const session = await api.open({ ...actor, ...source.config, connection, sqlRead: true, sqlWrite: false, page: 'explorer', fingerprint: 'read' });
            try {
                const reply = await runPluginCall(
                    { operation: 'read', connectionId: connection.id, revision, call: pluginCall(method, args) },
                    connection,
                    session.manifest,
                    session,
                    false,
                    call => api.call(actor, session.sessionId, randomUUID(), call),
                );
                if (method === 'stores') pages.push(reply.data.rows.length);
                return { connectionId: connection.id, revision, ...reply };
            } finally {
                await api.close(actor, session.sessionId);
            }
        }
        const read = async (method, params, topK) => {
            const input = { method, args: JSON.stringify({ table: 'orders', ...params }), topK };
            return normalizePluginResult(input, await page(input), page);
        };
        const columns = async () => (await page({ method: 'describeTable', args: JSON.stringify({ table: 'orders', metadata: true }) })).data;
        assert.equal((await columns()).origin, 'declared');
        const annual = async () => {
            const table = await read('monthly', { status: 'valid' });
            assert.equal(table.rows.length, 12);
            assert.equal(table.scope, 'complete');
            return table.rows.reduce((sum, row) => sum + row.amount, 0);
        };
        assert.equal(await annual(), 144000);
        const stores = await read('stores', { month: '2025-01' });
        assert.deepEqual(pages, [50, 50, 20]);
        assert.equal(stores.scope, 'complete');
        assert.equal(stores.rows.length, 120);
        assert.equal((await read('scan', { limit: 50 })).scope, 'partial');
        assert.equal((await read('search', { topK: 3 })).scope, 'partial');
        assert.equal((await read('search', { topK: 3 }, 3)).scope, 'topK');
        source.changeJanuary();
        assert.equal(await annual(), 144020);
        source.addDiscount();
        assert.equal((await columns()).columns.at(-1).name, 'discount_amount');
        console.log(target, 'passed', archive);
    } finally {
        for (const cleanup of after.reverse()) await cleanup();
        await rm(storage, { recursive: true, force: true });
    }
}

export async function verifyElectron(project, base) {
    const { build } = await import('esbuild');
    const { default: electron } = await import('electron');
    const { extractArchive, verifyManifest } = await import('@dory/app-host/manager/archive');
    const { setup } = await import(pathToFileURL(join(project, 'tests/driver/fixture.ts')).href);
    const {
        apps: [entry],
    } = JSON.parse(await readFile(join(project, 'dist/catalog-entry.json'), 'utf8'));
    const archive = join(project, 'dist', basename(entry.url));
    const temp = await mkdtemp(join(base, 'ipc-'));
    const after = [];
    try {
        const extracted = join(temp, 'extracted');
        await mkdir(extracted);
        await mkdir(join(temp, 'profile'));
        await extractArchive(archive, extracted, new AbortController().signal);
        const { manifest } = await verifyManifest(extracted, entry);
        const { config } = await setup({ after: cleanup => after.push(cleanup) });
        await writeFile(join(temp, 'source.json'), JSON.stringify({ manifest, config, root, node: process.execPath }));
        await writeFile(join(temp, 'package.json'), JSON.stringify({ type: 'module', main: 'main.js' }));
        await build({
            absWorkingDir: root,
            entryPoints: { main: 'scripts/acceptance/app-kit-orders-main.mjs', child: 'apps/electron/main/apps/runtime/child.ts' },
            platform: 'node',
            target: 'node24',
            format: 'esm',
            bundle: true,
            external: ['electron'],
            outdir: temp,
            banner: { js: "import { createRequire as __requireModule } from 'node:module'; const require = __requireModule(import.meta.url);" },
        });
        const child = spawn(electron, ['--user-data-dir=' + join(temp, 'profile'), temp], {
            cwd: temp,
            timeout: 210000,
            stdio: 'inherit',
            env: { HOME: temp, TMPDIR: temp, LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin' },
        });
        const [code] = await once(child, 'exit');
        assert.equal(code, 0);
    } finally {
        for (const cleanup of after.reverse()) await cleanup();
        await rm(temp, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'dory-orders-')));
    try {
        await packKit(base);
        const archives = [];
        for (const name of ['revenue-east', 'revenue-west']) {
            const env = { ...process.env, DORY_PORTABLE_APP_KIT: base, npm_config_prefer_offline: 'true' };
            execFileSync(process.execPath, [join(root, 'packages/create-app/index.mjs'), name, '--template', 'orders-example', '--yes'], { cwd: base, env, stdio: 'inherit' });
            const cwd = join(base, name);
            for (const script of ['typecheck', 'lint', 'format:check', 'test', 'check', 'package']) execFileSync('npm', ['run', script], { cwd, env, stdio: 'inherit' });
            await verifyOrders(cwd, base);
            if (target === 'desktop') await verifyElectron(cwd, base);
            const {
                apps: [entry],
            } = JSON.parse(await readFile(join(cwd, 'dist/catalog-entry.json'), 'utf8'));
            archives.push(join(cwd, 'dist', basename(entry.url)));
        }
        if (process.argv.includes('--web')) {
            execFileSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/tests/plugin-results.live.test.ts'], {
                cwd: join(root, 'apps/web'),
                env: { ...process.env, DORY_TEST_ORDER_ARCHIVES: archives.join(',') },
                stdio: 'inherit',
            });
        }
    } finally {
        if (process.argv.includes('--keep')) console.log('Projects retained in', base);
        else await rm(base, { recursive: true, force: true });
    }
}
