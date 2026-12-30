import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ImportSource, ImportDecision, ImportFileField, ImportResult } from '@dory/shared/types/connection-import';
import { fileVersion, scan, type Scan } from './discovery.js';
import { record, text } from './normalize.js';
import { saveBatch, type Destination } from './save.js';

interface Host {
    window: () => BrowserWindow | null;
    url: () => Promise<string>;
    runtimeSecret: () => string | undefined;
}
interface Session {
    id: string;
    owner: string;
    pathname: string;
    scans: Map<ImportSource, Scan>;
    preview: Set<string>;
    completed: Map<string, ImportResult>;
    expires: number;
    busy: boolean;
}
const lifetime = 15 * 60 * 1000;
const files: ImportFileField[] = ['privateKey', 'caCertificatePath', 'clientCertificatePath', 'clientPrivateKeyPath', 'path'];
function ensure(value: unknown): asserts value {
    if (!value) throw new Error('Forbidden');
}
async function authorize(host: Host, event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    const window = host.window();
    ensure(window && window.webContents === event.sender && frame && frame === event.sender.mainFrame);
    const origin = new URL(await host.url()).origin;
    const page = new URL(frame.url);
    ensure(page.origin === origin && ['127.0.0.1', 'localhost'].includes(page.hostname));
    const secret = host.runtimeSecret();
    ensure(secret || !app.isPackaged);
    const request = async (path: string, body?: unknown) => {
        const response = await event.sender.session.fetch(origin + path, {
            method: body ? 'POST' : 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: { ...(secret ? { 'x-dory-runtime-secret': secret } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        ensure(response.ok);
        return record(await response.json());
    };
    const access = await request('/api/desktop/app-context');
    const organizationId = text(access.organizationId);
    const slug = decodeURIComponent(page.pathname.split('/')[1] ?? '');
    ensure(access.userId && access.loginId && organizationId && access.create === true && (slug === organizationId || slug === access.slug));
    const active = new URL(frame.url);
    ensure(frame === event.sender.mainFrame && active.origin === origin && active.pathname === page.pathname);
    const owner = JSON.stringify([event.sender.id, access.userId, access.loginId, organizationId, page.pathname]);
    async function action(actionId: string, input: unknown) {
        const envelope = await request('/api/actions/execute', { actionId, input, organizationId });
        ensure(envelope.ok);
        return record(envelope.data);
    }
    return { owner, window, slug, action, pathname: page.pathname };
}
export function registerConnectionImport(host: Host) {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return;
    const home = app.getPath('home');
    const env = {
        home,
        appData: app.getPath('appData'),
        localData: process.platform === 'win32' ? process.env.LOCALAPPDATA || join(home, 'AppData', 'Local') : app.getPath('appData'),
        platform: process.platform,
    };
    const sources: ImportSource[] = ['tableplus', 'sequelace', 'dbeaver', 'datagrip', 'beekeeper', 'navicat'];
    if (process.platform !== 'darwin') sources.splice(sources.indexOf('sequelace'), 1);
    let current: Session | undefined;
    function clear() {
        current = undefined;
    }
    setInterval(() => {
        if (current && current.expires < Date.now()) clear();
    }, 60000).unref();
    app.on('browser-window-created', (_, window) => {
        window.webContents.on('did-start-navigation', event => {
            if (!current || !event.isMainFrame || window !== host.window()) return;
            // Next.js can update history while a dialog is open. Keep the session only on this document and route.
            if (!event.isSameDocument || new URL(event.url).pathname !== current.pathname) clear();
        });
        window.once('closed', () => {
            if (!host.window() || window === host.window()) clear();
        });
    });
    async function invoke(event: IpcMainInvokeEvent, operation: string, sessionId: string, ...args: unknown[]) {
        const auth = await authorize(host, event);
        if (operation === 'discover' || operation === 'openProject') {
            ensure(!current?.busy);
            let folder: string | undefined;
            if (operation === 'openProject') {
                const pick = await dialog.showOpenDialog(auth.window, { properties: ['openDirectory'] });
                if (pick.canceled) return null;
                folder = pick.filePaths[0];
                ensure(folder && (await authorize(host, event)).owner === auth.owner && !current?.busy);
            }
            const requested = folder ? sources.filter(source => source === 'dbeaver' || source === 'datagrip') : sources;
            const session: Session = {
                id: randomUUID(),
                owner: auth.owner,
                pathname: auth.pathname,
                scans: new Map(),
                preview: new Set(),
                completed: new Map(),
                expires: Date.now() + lifetime,
                busy: false,
            };
            current = session;
            const summaries = await Promise.all(
                requested.map(async source => {
                    const found = await scan(source, env, folder);
                    session.scans.set(source, found);
                    return found.summary;
                }),
            );
            ensure(current === session);
            return { id: session.id, organization: auth.slug, sources: summaries };
        }
        const session = current;
        ensure(session && session.id === sessionId && session.owner === auth.owner && session.expires > Date.now());
        if (operation === 'cancel') {
            clear();
            return;
        }
        ensure(!session.busy);
        session.expires = Date.now() + lifetime;
        const [first, second] = args;
        if (operation === 'preview') {
            ensure(Array.isArray(first) && first.length <= sources.length);
            const items = sources.filter(s => first.includes(s)).flatMap(s => session.scans.get(s)?.entries.map(e => e.preview) ?? []);
            session.preview = new Set(items.map(i => i.id));
            return items;
        }
        const entries = new Map(
            [...session.scans.values()]
                .flatMap(s => s.entries)
                .filter(e => session.preview.has(e.preview.id))
                .map(e => [e.preview.id, e]),
        );
        session.busy = true;
        try {
            if (operation === 'chooseLocation') {
                const source = sources.find(s => s === first);
                ensure(source);
                const directory = (source === 'dbeaver' || source === 'datagrip') && second !== true;
                const extensions =
                    source === 'dbeaver'
                        ? ['json']
                        : source === 'datagrip'
                          ? ['xml']
                          : source === 'navicat'
                            ? ['ncx']
                            : source === 'beekeeper'
                              ? ['db']
                              : ['plist', 'json', 'xml', 'tableplusconnection'];
                const pick = await dialog.showOpenDialog(auth.window, {
                    properties: [directory ? 'openDirectory' : 'openFile'],
                    filters: directory ? [] : [{ name: source, extensions }],
                });
                if (pick.canceled) return null;
                ensure(current === session);
                const result = await scan(source, env, pick.filePaths[0]);
                session.scans.set(source, result);
                session.preview.clear();
                return result.summary;
            }
            if (operation === 'chooseFile') {
                const entry = entries.get(text(first));
                ensure(entry);
                const item = entry.preview;
                const field = files.find(f => f === second);
                ensure(item && field && item.requiredFiles.includes(field));
                const pick = await dialog.showOpenDialog(auth.window, { properties: ['openFile'] });
                if (pick.canceled) return null;
                ensure(current === session);
                const path = pick.filePaths[0];
                const version = await fileVersion(path, field === 'path' ? Number.MAX_SAFE_INTEGER : 128 * 1024);
                entry.confirmedFiles ??= new Map();
                entry.confirmedFiles.set(path, version);
                if (field === 'path') item.path = path;
                else if (field === 'privateKey' && item.ssh) item.ssh.privateKeyPath = path;
                else if (field !== 'privateKey') item.tls[field] = path;
                item.requiredFiles = item.requiredFiles.filter(f => f !== field);
                return item;
            }
            ensure(operation === 'commit' && Array.isArray(first) && first.length <= entries.size && typeof second === 'boolean');
            const decisions: ImportDecision[] = first.map(raw => {
                const input = record(raw);
                ensure(typeof input.id === 'string' && entries.has(input.id) && typeof input.separate === 'boolean');
                return { id: input.id, edits: record(input.edits), separate: input.separate, credentials: second ? record(input.credentials) : undefined };
            });
            ensure(new Set(decisions.map(d => d.id)).size === decisions.length);
            const check = async () => {
                const next = await authorize(host, event);
                ensure(next.owner === session.owner && current === session);
                return next.action;
            };
            const destination: Destination = {
                async list() {
                    const data = await (await check())('connection.list', {});
                    ensure(Array.isArray(data.connections));
                    return data.connections;
                },
                async create(payload) {
                    const data = await (await check())('connection.create', { payload });
                    const id = text(record(data.connection).id);
                    ensure(id);
                    return id;
                },
            };
            return await saveBatch(entries, decisions, second, destination, session.completed, () => current !== session);
        } finally {
            session.busy = false;
        }
    }
    ipcMain.handle('connection-import', async (event, method: string, id: string, ...args: unknown[]) => {
        try {
            return await invoke(event, method, id, ...args);
        } catch {
            throw new Error('CONNECTION_IMPORT_UNAVAILABLE');
        }
    });
}
