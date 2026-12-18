// Run with Electron on macOS after compiling Dory. No network or external plugin required.
import { app, session, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CollectionBrowser, browserPartition, allowedRequest } from '../../apps/electron/dist-electron/main/apps/collection-browser.js';
import { DriverRuntime } from '../../apps/electron/dist-electron/main/apps/runtime/index.js';

async function run() {
    const base = await mkdtemp(join(tmpdir(), 'dory-browser-fixture-'));
    app.setPath('userData', base);
    app.on('window-all-closed', () => {});
    await app.whenReady();
    const root = fileURLToPath(new URL('../../tests/fixtures/apps/browser/', import.meta.url));
    const manifest = JSON.parse(await readFile(join(root, '../memory/dory.manifest.json'), 'utf8'));
    const site = { id: 'reports', home: 'https://reports.example.test/', login: 'https://reports.example.test/login', resourceOrigins: ['https://assets.example.test'] };
    const sites = [site];
    Object.assign(manifest.driver, { capabilities: ['data.scan'], methods: ['browserSession', 'collectWithBrowser'], browserSites: sites });
    const identity = { userId: 'fixture', organizationId: 'test', connectionId: 'app_example', appId: manifest.id };
    const sid = randomUUID();
    let prompts = 0;
    let allow = false;
    const browser = new CollectionBrowser(async () => {
        prompts++;
        return allow;
    });
    const drivers = new DriverRuntime(() => browser.revoke(sid));
    const signal = new AbortController().signal;
    const control = (action, extra = {}) => browser.run(identity, sid, sites, 'browserSession', { action, site: site.id, ...extra }, signal, () => assert.fail());
    const collect = () => {
        const args = { site: site.id };
        return browser.run(identity, sid, sites, 'collectWithBrowser', args, signal, context =>
            drivers.call(sid, randomUUID(), { method: 'invoke', params: { method: 'collectWithBrowser', args } }, context),
        );
    };
    let ok = false;
    try {
        for (const url of ['https://reports.example.test.evil.test/', 'http://reports.example.test/', 'https://reports.example.test:8080/', 'file:///tmp/data']) {
            assert.equal(allowedRequest(site, url, false), false);
        }
        assert.equal(allowedRequest(site, site.resourceOrigins[0], true), false);
        assert.equal(allowedRequest(site, site.resourceOrigins[0], false), true);
        const key = browserPartition(identity, site);
        assert.equal(key.startsWith('persist:'), true);
        assert.equal(browserPartition({ ...identity, development: true }, site).startsWith('persist:'), false);
        for (const name of Object.keys(identity)) assert.notEqual(key, browserPartition({ ...identity, [name]: 'different' }, site));
        assert.notEqual(key, browserPartition(identity, { ...site, id: 'other' }));
        assert.notEqual(key, browserPartition(identity, { ...site, resourceOrigins: [] }));
        const profile = session.fromPartition(key);
        assert.notEqual(profile, session.defaultSession);
        profile.protocol.handle('https', req => {
            const body =
                req.url === site.login
                    ? '<script>document.cookie="fixture=yes; path=/; secure; max-age=600"</script>'
                    : '<body><script>if (!document.cookie.includes("fixture=yes")) history.replaceState(null, "", "/login?expired=1")</script>Report</body>';
            return new Response(body, { headers: { 'Content-Type': 'text/html' } });
        });
        const cookies = () => profile.cookies.get({ name: 'fixture' });
        const features = await drivers.open(root, manifest, base, sid);
        assert.deepEqual(features.methods, manifest.driver.methods);
        assert.equal((await control('status')).data.available, true);
        await assert.rejects(control('login', { site: 'unknown' }), /FORBIDDEN/);
        await assert.rejects(control('login', { url: site.home }), /INVALID_REQUEST/);
        assert.equal(prompts, 0);
        await assert.rejects(collect(), /FORBIDDEN/);
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        allow = true;
        assert.equal((await control('login')).ok, true);
        const win = BrowserWindow.getAllWindows()[0];
        if (win.webContents.isLoading()) await once(win.webContents, 'did-finish-load');
        assert.equal(await win.webContents.executeJavaScript('typeof require + "/" + typeof window.doryApps'), 'undefined/undefined');
        assert.equal((await collect()).error, 'closeLogin');
        win.destroy();
        assert.equal((await cookies()).length, 1);
        assert.deepEqual(await collect(), { ok: true, data: 'Report' });
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        await control('clear');
        assert.equal((await cookies()).length, 0);
        assert.deepEqual(await collect(), { ok: false, error: 'login' });
        const controller = new AbortController();
        await assert.rejects(
            browser.run(identity, sid, sites, 'collectWithBrowser', { site: site.id }, controller.signal, async () => {
                assert.equal((await collect()).error, 'busy');
                controller.abort();
            }),
            { name: 'AbortError' },
        );
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        assert.equal((await control('login')).ok, true);
        assert.equal(prompts, 2);
        browser.revoke(sid);
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        allow = false;
        await assert.rejects(collect(), /FORBIDDEN/);
        assert.equal(prompts, 3);
        console.log('Origin limits, consent, isolated login, native collection, clear, cancellation and revocation passed');
        ok = true;
    } catch (error) {
        console.error(error);
    } finally {
        browser.revoke(sid);
        await drivers.close(sid);
        await drivers.stop();
        await rm(base, { recursive: true, force: true }).catch(() => {});
        app.exit(ok ? 0 : 1);
    }
}
void run().catch(e => {
    console.error(e);
    app.exit(1);
});
