import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { registerConnectionImport } from '../../../apps/electron/dist-electron/main/connection-import/index.js';

const root = process.env.DORY_IMPORT_TEST_HOME;
assert.ok(root);
for (const key of ['home', 'appData', 'userData']) {
    app.setPath(key, root);
    assert.equal(app.getPath(key), root);
}
process.env.LOCALAPPDATA = root;
app.whenReady()
    .then(async () => {
        let window;
        registerConnectionImport({ window: () => window, url: async () => 'http://127.0.0.1:3217', runtimeSecret: () => undefined });
        ipcMain.handle('apps:request', (_, method) => {
            if (method === 'list') return { result: { installed: [], connections: [], platform: process.platform, arch: process.arch } };
            if (method === 'catalogSnapshot') return { result: { revision: 1, ageMs: 0, entries: [] } };
            return { result: [] };
        });
        ipcMain.handle('apps:dev', () => ({ result: [] }));
        ipcMain.handle('theme:get', () => 'system');
        ipcMain.handle('locale:get', () => 'en-US');
        window = new BrowserWindow({
            show: false,
            width: 1320,
            height: 840,
            webPreferences: {
                preload: resolve('apps/electron/dist-electron/preload.cjs'),
                contextIsolation: true,
                nodeIntegration: false,
            },
        });
        await window.loadURL('about:blank');
    })
    .catch(e => {
        console.error(e);
        app.exit(1);
    });
