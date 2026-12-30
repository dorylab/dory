// Run from app-kit-smoke after creating an isolated project from the npm tarballs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyDataChange } from '@dory/app-host/data-verification';
import { createAppService } from '../../packages/app-host/src/server/service.ts';

const actor = { userId: 'tester', organizationId: 'scratch', loginId: 'kit-test' };
const bootstrap = fileURLToPath(new URL('../../apps/web/dist-scripts/app-host/driver.mjs', import.meta.url));
const trust = { url: 'https://example.test/catalog', publicKey: '' };
const offline = async () => {
    throw Error('Unexpected catalog request');
};

export async function install(api, bytes, manifest) {
    const token = await api.startImport('archive', actor);
    const chunk = 1024 * 1024;
    for (let offset = 0; offset < bytes.length; offset += chunk) {
        await api.importChunk(token, 'package.doryapp', offset, bytes.subarray(offset, offset + chunk), actor);
    }
    const candidate = await api.prepareImport(token, actor);
    assert.equal(candidate.manifest.id, manifest.id);
    await assert.rejects(api.approveImport(token, true, actor), /NATIVE_TRUST_REQUIRED/);
    await api.setNativeTrust(true);
    await assert.rejects(api.approveImport(token, false, actor), /NATIVE_TRUST_REQUIRED/);
    await api.approveImport(token, true, actor);
    for (let i = 0; i < 400; i++) {
        const state = await api.list(actor.userId);
        assert.equal(state.probe, undefined, 'Explorer-only installs must not wait for iframe probes');
        assert.deepEqual(state.failures, {});
        if (!state.jobs.length && state.installed.length) {
            assert.equal(state.installed[0].source, 'local');
            assert.equal(state.installed[0].enabled, true);
            assert.equal(await api.asset(manifest.id, manifest.version, '/', actor.userId), null);
            return;
        }
        await wait(50);
    }
    throw Error('Explorer installation timed out');
}

export async function testExplorerHost(project, bytes, manifest, base) {
    // Use the Developer Kit's temporary HTTP service / copied files, never a user's connection.
    const { setup } = await import(pathToFileURL(join(project, 'tests/driver/fixture.ts')).href);
    const after = [];
    const storage = await mkdtemp(join(base, 'explorer-host-'));
    try {
        const { config } = await setup({ after: cleanup => after.push(cleanup) });
        const target = process.platform === 'darwin' ? 'desktop' : 'server';
        const { api, stop } = await createAppService(storage, trust, bootstrap, offline, target);
        after.push(stop);
        await install(api, bytes, manifest);
        const connection = { id: 'app_1', appId: manifest.id, driverId: manifest.driver.id, appName: manifest.name, name: 'Test', configVersion: 1 };
        await api.test({ ...actor, ...config, appId: manifest.id });
        const open = (sqlWrite = true) => api.open({ ...actor, ...config, connection, sqlRead: true, sqlWrite, page: manifest.workspace.defaultView, fingerprint: 'grant' });
        const session = await open();
        assert.deepEqual(session.capabilities, manifest.driver.capabilities);
        const read = call => api.call(actor, session.sessionId, randomUUID(), call);
        const table = 'items';
        assert.deepEqual(await read({ method: 'listTables', params: {} }), [table]);
        const fields = await read({ method: 'describeTable', params: { table } });
        assert.deepEqual(
            fields.map(field => field.name),
            ['id', 'name'],
        );
        const first = await read({ method: 'scan', params: { table, columns: ['id'], limit: 1 } });
        const second = await read({ method: 'scan', params: { table, columns: ['id'], limit: 1, offset: first.nextOffset } });
        assert.deepEqual(first.rows, [{ id: 'apple' }]);
        assert.deepEqual(second.rows, [{ id: 'pear' }]);
        assert.equal(first.hasMore, true);
        assert.equal(second.hasMore, false);
        const id = 'orange';
        const values = { id, name: 'Orange' };
        const change = { method: 'insert', params: { table, id, values } };
        const query = { method: 'query', params: { table, id } };
        await assert.rejects(read(change), /FORBIDDEN/);
        assert.deepEqual((await read(query)).rows, []);
        // Simulate only the host grant passed after approval. The preview never receives this flag.
        assert.deepEqual(await api.call(actor, session.sessionId, randomUUID(), change, true), { affected: 1 });
        await api.close(actor, session.sessionId);
        await assert.rejects(read(query), /SESSION_CLOSED/);
        const next = await open(false);
        assert(!next.capabilities.includes('data.insert'));
        await assert.rejects(api.call(actor, next.sessionId, randomUUID(), change, true), /FORBIDDEN/);
        const reread = call => api.call(actor, next.sessionId, randomUUID(), call);
        assert.deepEqual(await reread(query), { rows: [{ id, values }], hasMore: false });
        assert.deepEqual(await verifyDataChange(change, false, reread), { verdict: 'matched' });
        await api.close(actor, next.sessionId);
        console.log(manifest.id + ' · ' + target + ' install, paged scan, gated insert and read-back passed');
    } finally {
        for (const cleanup of after.reverse()) await cleanup();
        await rm(storage, { recursive: true, force: true });
    }
}

export async function testExplorerPreview(project, env) {
    const { chromium, expect } = await import('@playwright/test');
    const browser = await chromium.launch();
    const preview = spawn(process.execPath, [join(project, 'node_modules/@getdory/app-kit/src/cli.mjs'), 'preview', '--locale', 'en', '--json'], {
        cwd: project,
        env: { ...env, DORY_DEV_NO_OPEN: '1' },
        stdio: ['ignore', 'pipe', 'inherit'],
        timeout: 85000,
    });
    try {
        for await (const line of createInterface({ input: preview.stdout })) {
            const event = JSON.parse(line);
            if (event.event === 'error') throw Error(event.error.code);
            if (event.event !== 'ready') continue;
            assert.equal(event.data.hmr, 'reload');
            const page = await browser.newPage();
            await page.goto(event.data.url);
            await expect(page.getByRole('combobox', { name: 'Table' })).toHaveValue('items');
            await expect(page.getByRole('cell')).toHaveText(['apple', 'Apple', 'pear', 'Pear']);
            await page.getByRole('button', { name: 'Reload' }).click();
            await expect(page.getByRole('cell')).toHaveCount(4);
            const result = await page.evaluate(async () => {
                const token = document.querySelector('meta[name="dory-session"]').content;
                const response = await fetch('/_kit/call', {
                    method: 'POST',
                    headers: { 'x-dory-session': token },
                    body: JSON.stringify({ viewId: 'explorer', method: 'insert', params: { table: 'items', id: 'kiwi', values: { name: 'Kiwi' } } }),
                });
                return response.json();
            });
            assert.deepEqual(result, { error: 'FORBIDDEN' });
            console.log('Read-only Explorer preview passed');
            return;
        }
        throw Error('Preview stopped before ready');
    } finally {
        preview.kill('SIGTERM');
        await browser.close();
    }
}
