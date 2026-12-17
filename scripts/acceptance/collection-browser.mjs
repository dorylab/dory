// Run with Electron after compiling Dory, passing the verified, unpacked OpenCLI Studio fixture directory.
import { app, session, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { CollectionBrowser, browserPartition, allowedRequest } from '../../apps/electron/dist-electron/main/apps/collection-browser.js';
import { DriverRuntime } from '../../apps/electron/dist-electron/main/apps/runtime/index.js';

async function run() {
    const root = process.argv[2];
    const base = await mkdtemp(join(tmpdir(), 'dory-browser-fixture-'));
    app.setPath('userData', base);
    app.on('window-all-closed', () => {});
    await app.whenReady();
    console.log('Electron ready');
    const browser = new CollectionBrowser();
    const identity = { userId: 'fixture', organizationId: 'test', connectionId: 'app_example', appId: 'local.opencli-studio' };
    const sid = randomUUID();
    const drivers = new DriverRuntime(() => browser.revoke(sid));
    const signal = new AbortController().signal;
    const control = (action, site = 'bilibili') => browser.run(identity, sid, 'browserSession', { action, site }, signal, () => assert.fail());
    const collect = (site, operation, extra = {}, abort = signal) => {
        const args = { site, operation, limit: 2, ...extra };
        const requestId = randomUUID();
        return browser.run(identity, sid, 'collectWithBrowser', args, abort, context => {
            abort.addEventListener('abort', () => drivers.cancel(sid, requestId), { once: true });
            return drivers.call(sid, requestId, { method: 'invoke', params: { method: 'collectWithBrowser', args } }, context);
        });
    };
    let ok = false;
    try {
        assert.equal(allowedRequest('bilibili', 'https://www.bilibili.com.example.org/', true), false);
        assert.equal(allowedRequest('zhihu', 'http://localhost:3000', true), false);
        assert.equal(allowedRequest('zhihu', 'https://www.bilibili.com/', true), false);
        assert.equal(allowedRequest('zhihu', 'file:///tmp/anything', false), false);
        let challenge = false;
        for (const site of ['zhihu', 'bilibili']) {
            const key = browserPartition(identity, site);
            const profile = session.fromPartition(key);
            assert.notEqual(profile, session.defaultSession);
            for (const name of Object.keys(identity)) assert.notEqual(key, browserPartition({ ...identity, [name]: 'different' }, site));
            profile.protocol.handle('https', req => {
                const url = new URL(req.url);
                const headers = { 'Access-Control-Allow-Origin': 'https://www.bilibili.com', 'Access-Control-Allow-Credentials': 'true' };
                if (url.pathname === '/login')
                    return new Response('<html><script>document.cookie="fixture=yes; path=/; domain=bilibili.com; secure; max-age=600"</script></html>', {
                        headers: { 'Content-Type': 'text/html' },
                    });
                if (url.pathname === '/') return new Response('<html><body>Fixture</body></html>', { headers: { 'Content-Type': 'text/html' } });
                if (url.pathname.endsWith('/popular'))
                    return Response.json({ data: { list: [{ title: 'Video', owner: { name: 'Fixture' }, stat: { view: 4 }, bvid: 'EXAMPLE' }] } }, { headers });
                if (url.pathname.endsWith('/nav')) return Response.json({ data: { wbi_img: {} } }, { headers });
                if (challenge && url.pathname.endsWith('/search/type')) return Response.json({ code: -101, data: null }, { headers });
                if (url.pathname.endsWith('/search/type')) return Response.json({ data: { result: [{ title: 'Search', author: 'Fixture', bvid: 'EXAMPLE' }] } }, { headers });
                if (url.pathname.endsWith('/hot-lists/total')) return Response.json({ data: [{ target: { title: 'Question', id: '12', answer_count: 8 } }] });
                return new Response('', { status: 404 });
            });
        }
        const manifest = JSON.parse(await readFile(join(root, 'dory.manifest.json'), 'utf8'));
        assert.equal(manifest.id, identity.appId);
        const directory = join(base, 'data');
        await mkdir(directory);
        await drivers.open(root, manifest, directory, sid);
        console.log('Driver ready');
        assert.equal((await control('login')).ok, true);
        const win = BrowserWindow.getAllWindows()[0];
        if (win.webContents.isLoading()) await once(win.webContents, 'did-finish-load');
        assert.equal(await win.webContents.executeJavaScript('typeof require + "/" + typeof window.doryApps'), 'undefined/undefined');
        assert.equal((await collect('bilibili', 'bilibili-hot')).error, 'closeLogin');
        win.destroy();
        console.log('Login closed');
        const cookies = () => session.fromPartition(browserPartition(identity, 'bilibili')).cookies.get({ name: 'fixture' });
        assert.equal((await cookies()).length, 1);
        for (const [site, op, extra, expected] of [
            ['bilibili', 'bilibili-hot', {}, 'Video'],
            ['bilibili', 'bilibili-search', { query: 'hello', days: 0, type: 'video', page: 1 }, 'Search'],
            ['zhihu', 'zhihu-hot', {}, 'Question'],
        ]) {
            const reply = await collect(site, op, extra);
            assert.ok(reply.ok, op + ' ' + reply.error);
            const page = await drivers.call(sid, randomUUID(), { method: 'scan', params: { table: reply.data.id, offset: 0, limit: 5 } });
            assert.equal(page.rows[0].title, expected);
            assert.equal(BrowserWindow.getAllWindows().length, 0);
            console.log(op, 'passed');
        }
        await control('clear');
        assert.equal((await cookies()).length, 0);
        challenge = true;
        const rejected = await collect('bilibili', 'bilibili-search', { query: 'private', days: 0, type: 'video', page: 1 });
        assert.equal(rejected.error, 'login');
        assert.equal((await drivers.call(sid, randomUUID(), { method: 'listTables', params: {} })).length, 3);
        assert.equal((await control('login')).ok, true);
        browser.revoke(sid);
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        await assert.rejects(collect('zhihu', 'zhihu-hot', {}, AbortSignal.timeout(100)));
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        console.log('Isolated login, clear and cancellation passed');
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
