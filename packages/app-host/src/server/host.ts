// Dedicated Node entrypoint. Only a private, local Unix socket accepts RPCs.
// The Next process authorizes users and resolves their grants before each RPC.
import { createPublicKey, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { serialize } from 'node:v8';
import { readMessage, type AppHost } from '../client.js';
import { serverCatalogTrust, type Trust } from '../manager/catalog.js';
import { errorCode } from '../runtime/wire.js';
import { receiveBackend } from '../backend-wire.js';
import { createAppService } from './service.js';

declare const BUILD_CATALOG: Trust;

// A fresh capability is shared only on the fork IPC channel, never in a URL,
// a mounted file, process arguments, or the driver's environment.
const token = randomUUID();
const managerErrors = new Set([
    'NATIVE_TRUST_REQUIRED',
    'IMPORT_EXPIRED',
    'LOCAL_BUILD_REQUIRED',
    'LOCAL_ID_REQUIRED',
    'NEWER_VERSION_REQUIRED',
    'APP_BUSY',
    'APP_DISABLED',
    'APP_MISSING',
    'APP_HEALTH_FAILED',
    'APP_INSTALL_FAILED',
    'APP_INSTALL_TIMEOUT',
    'VERIFICATION_FAILED',
    'CATALOG_UNAVAILABLE',
    'INCOMPATIBLE',
]);
async function handle(api: AppHost, socket: Socket) {
    try {
        const { method, args, token: provided } = (await readMessage(socket)) as { method: keyof AppHost; args: unknown[]; token: string };
        if (provided !== token) throw new Error('FORBIDDEN');
        if (method === 'backend' || !Object.hasOwn(api, method) || !Array.isArray(args)) throw new Error('INVALID_REQUEST');
        const result: unknown = await Reflect.apply(api[method], api, args);
        socket.end(serialize({ result }));
    } catch (error) {
        const code = error instanceof Error && managerErrors.has(error.message) ? error.message : errorCode(error, 'APP_HOST_UNAVAILABLE');
        socket.end(serialize({ error: code }));
    }
}

async function fetchAsset(url: string, signal: AbortSignal) {
    for (let i = 0; i < 6; ++i) {
        const target = new URL(url);
        if (target.protocol !== 'https:' || target.username || target.password) break;
        const response = await fetch(target, { signal, credentials: 'omit', redirect: 'manual' });
        const location = response.headers.get('location');
        if (!location || response.status < 300 || response.status > 399) return response;
        await response.body?.cancel();
        url = new URL(location, target).href;
    }
    throw new Error('CATALOG_UNAVAILABLE');
}

async function run() {
    if (!process.send || !process.argv[2]) throw new Error('INVALID_REQUEST');
    // The native development server uses macOS packages, but keeps the Web
    // service, driver processes and per-organization authorization.
    const macDev = process.platform === 'darwin' && process.arch === 'arm64' && process.env.NODE_ENV === 'development';
    const configured = {
        url: process.env.DORY_APP_CATALOG_URL?.trim() || BUILD_CATALOG.url,
        publicKey: process.env.DORY_APP_CATALOG_PUBLIC_KEY?.replace(/\\n/g, '\n').trim() || BUILD_CATALOG.publicKey,
    };
    const trust = serverCatalogTrust(configured, macDev);
    if (
        new URL(trust.url).protocol !== 'https:' ||
        (trust.publicKey && (!trust.publicKey.startsWith('-----BEGIN PUBLIC KEY-----') || createPublicKey(trust.publicKey).asymmetricKeyType !== 'ed25519'))
    ) {
        throw new Error('INVALID_CATALOG');
    }
    process.umask(0o077);
    await mkdir(process.argv[2], { recursive: true, mode: 0o700 });
    const storage = await realpath(process.argv[2]);
    const directory = join(storage, 'run');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error('INVALID_STORAGE');

    // Node 24's SQLite file lock lives for exactly this process's lifetime. Acquire
    // before touching staging or removing a stale socket, even after SIGKILL.
    const lock = new DatabaseSync(join(directory, 'writer.sqlite'));
    lock.exec('BEGIN EXCLUSIVE');
    const path = join(directory, 'host.sock');
    if (Buffer.byteLength(path + '.be') > 103) throw new Error('INVALID_STORAGE');
    await rm(path, { force: true });
    const driver = fileURLToPath(new URL('./driver.mjs', import.meta.url));
    const service = await createAppService(storage, trust, driver, fetchAsset, macDev ? 'desktop' : 'server');
    const server = createServer({ allowHalfOpen: true }, socket => void handle(service.api, socket));
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(path, resolve);
    });
    await chmod(path, 0o600);
    const backendServer = createServer(socket => void receiveBackend(socket, token, service.backend));
    await rm(path + '.be', { force: true });
    await new Promise<void>((resolve, reject) => {
        backendServer.once('error', reject);
        backendServer.listen(path + '.be', resolve);
    });
    await chmod(path + '.be', 0o600);
    let closing = false;
    async function shutdown() {
        if (closing) return;
        closing = true;
        backendServer.close();
        server.close();
        await service.stop();
        lock.close();
        process.exit();
    }
    process.once('disconnect', shutdown);
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    if (!process.connected) return shutdown();
    process.send({ type: 'ready', token });
}

run().catch(() => {
    console.error('[app-host] Failed to start. Check exclusive access to DORY_APPS_STORAGE_DIR and catalog settings.');
    process.exit(1);
});
