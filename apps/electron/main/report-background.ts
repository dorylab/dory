import { app, ipcMain, Menu, nativeImage, Tray, type BrowserWindow } from 'electron';
import Store from 'electron-store';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReportBackgroundState } from '@dory/shared/types/report-background';
import { APP_ID, isDev } from './constants.js';
import { createMainI18n } from './i18n.js';
import type { LogFn } from './logger.js';
import {
    backgroundAction,
    backgroundFlag,
    createBackgroundSettings,
    linuxLoginItem,
    nativeLoginItem,
    noLoginItem,
    startupMode,
    trustedBackgroundOrigin,
} from './report-background-settings.js';

function loginItem() {
    if (isDev || process.env.PORTABLE_EXECUTABLE_FILE) return noLoginItem;
    if (process.platform === 'darwin' || process.platform === 'win32') return nativeLoginItem(process.platform, APP_ID, process.execPath, app);
    if (process.platform !== 'linux') return noLoginItem;
    return linuxLoginItem(process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'), APP_ID, process.env.APPIMAGE || process.execPath);
}

/** A tray owner for the current Desktop process. Never starts a second DB or a separate scheduler. */
export function registerReportBackground(host: { window: () => BrowserWindow | null; url: () => Promise<string>; open: () => void; quit: () => void; logWarn: LogFn }) {
    const store = new Store<{ settings: Pick<ReportBackgroundState, 'mode' | 'login'> }>({ name: 'report-background', clearInvalidConfig: true });
    const settings = createBackgroundSettings(store.get('settings'), loginItem(), value => store.set('settings', value));
    let tray: Tray | null = null;
    function dispose() {
        tray?.destroy();
        tray = null;
    }
    function refresh() {
        if (!tray) return;
        const { t } = createMainI18n();
        tray.setToolTip(app.name + ' · ' + t('background.running'));
        tray.setContextMenu(
            Menu.buildFromTemplate([
                { label: t('background.running'), enabled: false },
                { type: 'separator' },
                { label: t('background.open'), click: host.open },
                {
                    label: t('background.pause'),
                    click: () => {
                        host.open();
                        try {
                            settings.change('pause');
                            dispose();
                        } catch (error) {
                            host.logWarn('[reports] could not pause background mode', error);
                        }
                    },
                },
                { type: 'separator' },
                { label: t('background.quit'), click: host.quit },
            ]),
        );
    }
    function start() {
        if (tray) return;
        const directory = isDev ? fileURLToPath(new URL('../../../web/public', import.meta.url)) : path.join(process.resourcesPath, 'standalone/apps/web/public');
        const image = nativeImage.createFromPath(path.join(directory, 'favicon-32x32.png'));
        if (image.isEmpty()) throw Error('Missing Dory tray icon');
        tray = new Tray(process.platform === 'darwin' ? image.resize({ width: 18, height: 18 }) : image);
        if (process.platform !== 'darwin') tray.on('click', host.open);
        refresh();
    }
    function status() {
        return settings.status(Boolean(tray && !tray.isDestroyed()));
    }
    const ready = () => Boolean(tray && !tray.isDestroyed());
    ipcMain.handle('report-background', async (event, command: unknown) => {
        const action = backgroundAction(command);
        const frame = event.senderFrame;
        if (!frame || event.sender !== host.window()?.webContents || frame !== event.sender.mainFrame) throw Error('Invalid report background sender');
        const origin = await host.url();
        if (event.sender !== host.window()?.webContents || frame !== event.sender.mainFrame || !trustedBackgroundOrigin(frame.url, origin))
            throw Error('Untrusted report background sender');
        try {
            if (action === 'enable' || action === 'resume') start();
            settings.change(action);
            if (action === 'pause' || action === 'disable') dispose();
        } catch (error) {
            if (settings.status(false).mode !== 'enabled') dispose();
            host.logWarn('[reports] background mode change failed', error);
            throw Error('Unable to update report background mode');
        }
        return status();
    });
    const saved = status();
    let macLogin = false;
    if (process.platform === 'darwin' && !isDev && saved.login) {
        try {
            macLogin = app.getLoginItemSettings().wasOpenedAtLogin;
        } catch (error) {
            host.logWarn('[reports] could not read login status', error);
        }
    }
    let mode = startupMode(saved, process.argv.includes(backgroundFlag), macLogin);
    if (saved.mode === 'enabled' && mode !== 'exit') {
        try {
            start();
        } catch (error) {
            dispose();
            host.logWarn('[reports] cannot create tray, falling back to foreground', error);
            mode = 'foreground';
        }
    }
    return { mode, ready, dispose, refresh };
}
