import { randomUUID } from 'node:crypto';
import { BlockList } from 'node:net';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, ipcMain, session, shell, WebContentsView } from 'electron';

import { createMainI18n } from './i18n.js';

type Host = { window: () => BrowserWindow | null; url: () => Promise<string> };

const localAddresses = new BlockList();
localAddresses.addSubnet('127.0.0.0', 8);
localAddresses.addAddress('0.0.0.0');
localAddresses.addAddress('::', 'ipv6');
localAddresses.addAddress('::1', 'ipv6');

// Parse again in the main process, including after redirects. URL normalizes
// alternate IP spellings and converts international hostnames to ASCII.
function webUrl(raw: unknown) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\x00-\x20\x7f\\]/.test(raw)) return null;
    const url = URL.parse(raw);
    if (!url || url.username || url.password) return null;
    const host = url.hostname.replace(/\.+$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')) return null;
    const local = host.startsWith('[') ? localAddresses.check(host.slice(1, -1), 'ipv6') : localAddresses.check(host);
    return local ? null : url;
}

export function registerChatLinks(host: Host) {
    ipcMain.handle('chat-link:open', async (event, raw: unknown, target: unknown) => {
        const frame = event.senderFrame;
        const parent = host.window();
        if (!parent || event.sender !== parent.webContents || !frame || frame !== event.sender.mainFrame) throw Error('Invalid chat link sender');
        const origin = new URL(await host.url());
        if (parent !== host.window() || parent.isDestroyed() || frame !== event.sender.mainFrame) throw Error('Invalid chat link sender');
        const source = new URL(frame.url);
        if (!['http:', 'https:'].includes(source.protocol) || !['localhost', '127.0.0.1'].includes(origin.hostname) || source.origin !== origin.origin)
            throw Error('Invalid chat link origin');
        const url = webUrl(raw);
        if (!url) throw Error('Invalid chat link');
        if (target === 'external') return shell.openExternal(url.href);
        if (target !== 'preview') throw Error('Invalid chat link target');
        await preview(parent, url);
    });
}

async function preview(parent: BrowserWindow, initial: URL) {
    const { t, locale } = createMainI18n();
    const profile = session.fromPartition('dory-chat-link-' + randomUUID(), { cache: false });
    profile.setPermissionCheckHandler(() => false);
    profile.setPermissionRequestHandler((_page, _permission, done) => done(false));
    profile.setDevicePermissionHandler(() => false);
    profile.on('will-download', event => event.preventDefault());
    profile.webRequest.onBeforeRequest((request, done) => done({ cancel: !webUrl(request.url) }));

    // Only the trusted toolbar has a preload. Web pages never share the
    // workspace session or a renderer with the controls or address display.
    const locked = { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, disableDialogs: true };
    const win = new BrowserWindow({
        parent,
        width: 1080,
        height: 780,
        minWidth: 520,
        minHeight: 360,
        show: false,
        autoHideMenuBar: true,
        title: 'Dory · ' + initial.host,
        webPreferences: { ...locked, preload: fileURLToPath(new URL('./chat-link-toolbar.cjs', import.meta.url)) },
    });
    const toolbar = win.webContents;
    const view = new WebContentsView({ webPreferences: { ...locked, session: profile } });
    const page = view.webContents;
    win.contentView.addChildView(view);
    const layout = () => {
        const [width, height] = win.getContentSize();
        view.setBounds({ x: 0, y: 48, width, height: Math.max(0, height - 48) });
    };
    layout();
    win.on('resize', layout);
    win.on('page-title-updated', event => event.preventDefault());
    const closeWithParent = () => win.destroy();
    parent.on('hide', closeWithParent);
    parent.on('closed', closeWithParent);
    win.on('closed', () => {
        parent.off('hide', closeWithParent);
        parent.off('closed', closeWithParent);
        if (!page.isDestroyed()) page.close();
        void profile.clearStorageData().catch(() => {});
    });
    for (const contents of [toolbar, page]) {
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('before-input-event', (event, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape') {
                event.preventDefault();
                win.close();
            }
        });
    }
    toolbar.on('will-navigate', event => event.preventDefault());
    page.on('will-frame-navigate', event => {
        if (!webUrl(event.url)) event.preventDefault();
    });
    page.on('will-redirect', event => {
        if (!webUrl(event.url)) event.preventDefault();
    });
    page.on('login', (event, _response, _auth, cancel) => {
        event.preventDefault();
        cancel();
    });

    let current = initial;
    const history = page.navigationHistory;
    function update(failed = false) {
        if (win.isDestroyed() || page.isDestroyed()) return;
        win.setTitle('Dory · ' + current.host);
        view.setVisible(!failed);
        toolbar.send('chat-link:state', {
            origin: current.origin,
            back: history.canGoBack(),
            forward: history.canGoForward(),
            failed,
        });
    }
    function navigated() {
        const next = webUrl(page.getURL());
        if (next) current = next;
        update(!next);
    }
    page.on('did-navigate', navigated);
    page.on('did-navigate-in-page', (_event, _url, main) => {
        if (main) navigated();
    });
    page.on('did-fail-load', (_event, code, _description, url, main) => {
        if (!main || code === -3) return; // Navigation was superseded.
        current = webUrl(url) ?? current;
        update(true);
    });
    page.on('render-process-gone', () => update(true));

    const load = () => void page.loadURL(current.href).catch(() => update(true));
    toolbar.ipc.on('chat-link:action', (event, action: unknown) => {
        if (event.senderFrame !== toolbar.mainFrame || page.isDestroyed()) return;
        if (action === 'back' && history.canGoBack()) history.goBack();
        if (action === 'forward' && history.canGoForward()) history.goForward();
        if (action === 'reload') load();
        if (action === 'external') void shell.openExternal(current.href).catch(() => update(true));
    });
    try {
        await win.loadFile(fileURLToPath(new URL('./chat-link-toolbar.html', import.meta.url)));
    } catch (error) {
        if (!win.isDestroyed()) win.destroy();
        throw error;
    }
    if (win.isDestroyed()) return;
    toolbar.send('chat-link:labels', {
        locale,
        back: t('chatLink.back'),
        forward: t('chatLink.forward'),
        reload: t('chatLink.reload'),
        external: t('chatLink.external'),
        failed: t('chatLink.failed'),
    });
    update();
    if (parent.isVisible()) win.show();
    load();
}
