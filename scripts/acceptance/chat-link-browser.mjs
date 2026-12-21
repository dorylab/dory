// Run with Electron after compiling Dory. All HTTP(S) responses and system browser opens stay in this process.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, session, shell } from 'electron';

async function until(check, description) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (await check()) return;
        await sleep(40);
    }
    assert.fail('Timed out waiting for ' + description);
}

async function run() {
    const base = mkdtempSync(join(tmpdir(), 'dory-chat-links-'));
    app.setPath('userData', base);
    app.setPath('sessionData', base);
    app.on('window-all-closed', () => {});
    app.dock?.hide();
    const external = [];
    shell.openExternal = async url => {
        external.push(url);
    };
    const build = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../../apps/electron/dist-electron', import.meta.url));
    const home = 'http://127.0.0.1:41721/';
    const first = 'https://first.example.test/start';
    const second = 'https://second.example.test/report?query=1#result';
    const requests = [];
    function serve(request) {
        requests.push(request.url);
        if (request.url.endsWith('/offline') && requests.filter(url => url === request.url).length === 1) return Response.error();
        if (request.url.endsWith('/redirect')) return Response.redirect(home + 'private');
        if (request.url.endsWith('/download')) return new Response('fixture', { headers: { 'Content-Disposition': 'attachment; filename="chat-link.txt"' } });
        return new Response('<!doctype html><title>Untrusted title</title><p>Offline fixture</p>', { headers: { 'Content-Type': 'text/html' } });
    }
    const ready = profile => {
        profile.protocol.handle('http', serve);
        profile.protocol.handle('https', serve);
    };
    let ok = false;
    try {
        await app.whenReady();
        ready(session.defaultSession);
        app.on('session-created', ready);
        const { registerChatLinks } = await import(pathToFileURL(join(build, 'main/chat-link-browser.js')));
        const hostOptions = { show: false, webPreferences: { preload: join(build, 'preload.cjs'), sandbox: true, contextIsolation: true } };
        const parent = new BrowserWindow(hostOptions);
        registerChatLinks({ window: () => parent, url: async () => home });
        const open = (url, target, win = parent) => win.webContents.executeJavaScript('window.chatLinkBridge.open(' + JSON.stringify(url) + ',' + JSON.stringify(target) + ')');
        await parent.loadURL(home);

        await open(first, 'external');
        assert.deepEqual(external, [first]);
        assert.equal(BrowserWindow.getAllWindows().length, 1);
        const impostor = new BrowserWindow(hostOptions);
        await impostor.loadURL(home);
        await assert.rejects(open(first, 'external', impostor), /Invalid chat link sender/);
        impostor.destroy();
        await parent.loadURL(first);
        await assert.rejects(open(first, 'external'), /Invalid chat link origin/);
        await parent.loadURL(home);
        for (const url of [
            'javascript:alert(1)',
            'dory://artifacts/a',
            'file:///tmp/test',
            'https://user:pass@first.example.test/',
            'https://first.example.test/\n',
            home,
            'http://127.1/',
            'http://localhost./',
            'http://[::1]/',
            'http://[::ffff:127.0.0.1]/',
        ]) {
            await assert.rejects(open(url, 'external'), /Invalid chat link/);
        }
        await assert.rejects(open(first, 'invalid'), /Invalid chat link target/);
        await assert.rejects(open('data:text/html,hi', 'preview'), /Invalid chat link/);
        assert.deepEqual(external, [first]);

        await session.defaultSession.cookies.set({ url: first, name: 'workspace', value: 'private' });
        await open(first, 'preview');
        assert.equal(BrowserWindow.getAllWindows().length, 2);
        const [popup] = parent.getChildWindows();
        const toolbar = code => popup.webContents.executeJavaScript(code);
        const origin = () => toolbar('document.querySelector("#origin").textContent');
        const [view] = popup.contentView.children;
        const page = view.webContents;
        await until(() => page.getURL() === first && !page.isLoading(), 'first page');
        assert.equal(await origin(), new URL(first).origin);
        assert.equal(popup.getTitle(), 'Dory · first.example.test');
        assert.ok(view.getBounds().y > 0);
        assert.notEqual(page.session, session.defaultSession);
        assert.equal(page.session.isPersistent(), false);
        assert.equal(await page.executeJavaScript('document.cookie'), '');
        assert.equal(
            await page.executeJavaScript('[typeof require, typeof process, typeof window.chatLinkBridge, typeof window.doryApps, typeof window.authBridge].join()'),
            Array(5).fill('undefined').join(),
        );
        assert.equal(await page.executeJavaScript('navigator.permissions.query({name: "geolocation"}).then(result => result.state)'), 'denied');
        assert.equal(await page.executeJavaScript('window.open("https://third.example.test/") === null'), true);
        assert.equal(BrowserWindow.getAllWindows().length, 2);
        // Chromium skips history entries created without a user gesture.
        await page.executeJavaScript('document.cookie = "preview=private"; location.assign(' + JSON.stringify(second) + ')', true);
        await until(async () => page.getURL() === second && (await origin()) === new URL(second).origin, 'updated origin');
        await toolbar('document.querySelector("#external").click()');
        await until(() => external.length === 2, 'toolbar open');
        assert.deepEqual(external, [first, second]);
        await toolbar('document.querySelector("#back").click()');
        await until(async () => page.getURL() === first && (await origin()) === new URL(first).origin, 'back');
        await toolbar('document.querySelector("#forward").click()');
        await until(async () => page.getURL() === second && (await origin()) === new URL(second).origin, 'forward');

        const denied = [];
        page.on('will-frame-navigate', event => {
            if (event.defaultPrevented) denied.push(event.url);
        });
        await page.executeJavaScript('location.assign(' + JSON.stringify(home + 'private') + ')');
        await until(() => denied.includes(home + 'private'), 'blocked navigation');
        assert.equal(page.getURL(), second);
        let downloadBlocked = false;
        page.session.on('will-download', event => {
            downloadBlocked = event.defaultPrevented;
        });
        await page.executeJavaScript('location.assign("/download")');
        await until(() => downloadBlocked, 'download cancellation');
        assert.equal(parent.webContents.getURL(), home);
        popup.destroy();
        await until(() => page.isDestroyed(), 'isolated view cleanup');

        await open(first, 'preview');
        const [next] = parent.getChildWindows();
        const isolated = next.contentView.children[0].webContents;
        await until(() => isolated.getURL() === first && !isolated.isLoading(), 'second preview');
        assert.equal(await isolated.executeJavaScript('document.cookie'), '');
        await isolated.executeJavaScript('location.assign("/redirect")');
        await until(() => requests.includes('https://first.example.test/redirect') && !isolated.isLoading(), 'blocked redirect');
        assert.equal(requests.includes(home + 'private'), false);
        assert.deepEqual(external, [first, second]);
        assert.equal(BrowserWindow.getAllWindows().length, 2);
        next.destroy();

        const offline = 'https://first.example.test/offline';
        await open(offline, 'preview');
        const [failed] = parent.getChildWindows();
        const content = failed.contentView.children[0].webContents;
        const failureVisible = () => failed.webContents.executeJavaScript('!document.querySelector("#failed").hidden');
        await until(failureVisible, 'load failure message');
        await failed.webContents.executeJavaScript('document.querySelector("#reload").click()');
        await until(async () => content.getURL() === offline && !content.isLoading() && !(await failureVisible()), 'successful retry');
        assert.deepEqual(external, [first, second]);
        parent.destroy();
        await until(() => failed.isDestroyed() && content.isDestroyed(), 'parent cleanup');
        console.log('Chat links passed: IPC, external dispatch, isolated previews, toolbar navigation, permissions, redirects, downloads and cleanup.');
        ok = true;
    } finally {
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
        await rm(base, { recursive: true, force: true }).catch(() => {});
        if (ok) app.exit(0);
    }
}

void run().catch(error => {
    console.error(error);
    app.exit(1);
});
