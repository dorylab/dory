// Run with a temporary build and user-data directory only, using the development Electron binary.
import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sandbox = process.env.DORY_REPORT_TEST_HOME;
const build = process.env.DORY_REPORT_TEST_BUILD;
assert.ok(sandbox && build);
assert.equal(app.isPackaged, false);
for (const key of ['appData', 'home', 'userData', 'sessionData']) app.setPath(key, sandbox);
app.setLoginItemSettings = () => assert.fail('Native login changes forbidden in test');
setTimeout(() => {
    console.error('Report tray test timed out');
    app.exit(1);
}, 20000);
app.whenReady()
    .then(async () => {
        const { registerReportBackground } = await import(pathToFileURL(join(build, 'main/report-background.js')).href);
        const { createMainWindow, getMainWindow, setMainWindowQuitting } = await import(pathToFileURL(join(build, 'main/window.js')).href);
        assert.ok(app.getPath('userData').startsWith(sandbox));
        const server = createServer((_req, res) => res.end('<!doctype html><title>Background test</title>'));
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = 'http://127.0.0.1:' + server.address().port;
        const webPreferences = { contextIsolation: true, nodeIntegration: false, preload: join(build, 'preload.cjs') };
        let owner;
        createMainWindow({ preloadPath: webPreferences.preload, log: () => {}, resident: () => owner?.ready() ?? false });
        const main = getMainWindow();
        assert.ok(main);
        const other = new BrowserWindow({ show: false, webPreferences });
        const host = { window: () => main, url: async () => url, open: () => {}, quit: () => {}, logWarn: () => {} };
        owner = registerReportBackground(host);
        async function invoke(window, action) {
            return window.webContents.executeJavaScript('window.reportBackground(' + JSON.stringify(action) + ')');
        }
        await main.loadURL(url);
        await other.loadURL(url);
        assert.equal((await invoke(main, 'status')).mode, 'disabled');
        assert.equal((await invoke(main, 'enable')).running, true);
        assert.equal(owner.ready(), true);
        main.close();
        assert.equal(main.isDestroyed(), false);
        assert.equal((await invoke(main, 'status')).running, true);
        await assert.rejects(invoke(other, 'disable'), /Invalid report background sender/);
        await main.loadURL('about:blank');
        await assert.rejects(invoke(main, 'disable'), /Untrusted report background sender/);
        await main.loadURL(url);
        owner.dispose();
        ipcMain.removeHandler('report-background');
        owner = registerReportBackground(host);
        assert.equal(owner.ready(), true);
        assert.equal((await invoke(main, 'pause')).running, false);
        assert.equal(owner.ready(), false);
        assert.equal((await invoke(main, 'resume')).running, true);
        assert.equal((await invoke(main, 'disable')).mode, 'disabled');
        assert.equal(owner.ready(), false);
        await invoke(main, 'enable');
        setMainWindowQuitting(true);
        await new Promise(resolve => {
            main.once('closed', resolve);
            main.close();
        });
        assert.equal(main.isDestroyed(), true);
        assert.equal(getMainWindow(), null);
        console.log('Report background IPC, tray and preference checks passed');
        app.exit(0);
    })
    .catch(error => {
        console.error(error);
        app.exit(1);
    });
