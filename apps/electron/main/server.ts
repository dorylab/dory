import fs from 'node:fs';
import http from 'node:http';
import net, { AddressInfo } from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { parse as parseDotEnv } from 'dotenv';
import { APP_BASE_URL, DISTRIBUTION, PROTOCOL, isBetaDistribution } from './constants.js';
import type { LogFn } from './logger.js';
import { matchesDesktopRuntime, runtimeOwnerAlive } from './runtime-ownership.js';
import { resolveDesktopDataPaths } from './storage-paths.js';
import { ensureDesktopSecrets } from './desktop-secrets.js';
import { bindAppAgents, type AppAgents } from './app-agent-ipc.js';

interface CreateStandaloneServerManagerOptions {
    onUnexpectedExit?: () => void;
    isDev: boolean;
    userDataPath: string;
    databasePath: string;
    log: LogFn;
    logWarn: LogFn;
    logError: LogFn;
}

type DesktopServerEnvOptions = {
    childEnv: NodeJS.ProcessEnv;
    userDataPath: string;
    databasePath: string;
    hostname: string;
    port: number;
    localRuntimeSecret?: string;
    logWarn: LogFn;
};

type DesktopServerPortSelection = {
    port: number;
    shouldPersist: boolean;
};

const DESKTOP_SERVER_CONFIG_FILE_NAME = 'desktop-server.json';
const LOCAL_RUNTIME_STATE_FILE_NAME = 'local-runtime.json';
const LOCAL_RUNTIME_LOCK_FILE_NAME = 'local-runtime.lock';
const LOCAL_RUNTIME_SECRET_HEADER = 'x-dory-runtime-secret';
const LOCAL_RUNTIME_PROTOCOL_VERSION = 1;

type LocalRuntimeState = {
    version: 1;
    protocolVersion: number;
    pid: number;
    baseUrl: string;
    secret: string;
    profile: 'desktop';
    dbType: 'pglite';
    userDataDir: string;
    pglitePath: string;
    startedAt: string;
};

export function createStandaloneServerManager({ isDev, userDataPath, databasePath, log, logWarn, logError, onUnexpectedExit }: CreateStandaloneServerManagerOptions) {
    let cachedServerUrl: string | null = null;
    let pendingServerUrlPromise: Promise<string> | null = null;
    let nextProc: ChildProcess | null = null;
    let appAgents: AppAgents | undefined;
    let localRuntimeCleanup: (() => void) | null = null;

    function getStandaloneDir() {
        // Matches electron-builder extraResources: { to: "standalone" }
        return path.join(process.resourcesPath, 'standalone');
    }

    function stopStandaloneServer() {
        // Keep a pending startup shared while it acquires the workspace lock, even if a second launch arrives.
        cachedServerUrl = null;
        try {
            if (nextProc) {
                log('[electron] stopping Next server...');
                nextProc.kill();
            }
        } catch (error) {
            logError('[electron] stop Next error:', error);
        } finally {
            nextProc = null;
            localRuntimeCleanup?.();
            localRuntimeCleanup = null;
        }
    }

    async function startStandaloneServer(): Promise<string> {
        const standaloneDir = getStandaloneDir();
        const serverPath = path.join(standaloneDir, 'apps/web/server.js');
        const bootstrapPath = path.join(standaloneDir, 'apps/web/dist-scripts/bootstrap.mjs');
        const childEnv = {
            ...loadStandaloneEnv(standaloneDir),
            ...process.env,
        };

        log('[electron] standaloneDir:', standaloneDir);
        log('[electron] bootstrapPath:', bootstrapPath);
        log('[electron] serverPath:', serverPath);

        if (!fs.existsSync(bootstrapPath)) {
            throw new Error(`Bootstrap script not found: ${bootstrapPath}\n` + 'Please confirm apps/web/dist-scripts/bootstrap.mjs is included in release/standalone.');
        }

        if (!fs.existsSync(serverPath)) {
            throw new Error(
                `Next standalone build output not found: ${serverPath}\n` +
                    'Please confirm electron-builder copied release/standalone to extraResources/standalone (see build.extraResources).',
            );
        }

        const existingRuntimeUrl = await findExistingLocalRuntime(userDataPath, databasePath, logWarn);
        if (existingRuntimeUrl) {
            log('[electron] connected to existing Dory Local Runtime:', existingRuntimeUrl);
            return existingRuntimeUrl;
        }

        stopStandaloneServer();

        const hostname = '127.0.0.1';
        const portSelection = await resolveDesktopServerPort({
            childEnv,
            userDataPath,
            hostname,
            logWarn,
        });
        const port = portSelection.port;
        const localRuntimeSecret = randomBytes(32).toString('base64url');
        localRuntimeCleanup = acquireLocalRuntimeOwnership({
            userDataPath,
            databasePath,
            baseUrl: `http://${hostname}:${port}`,
            secret: localRuntimeSecret,
            logWarn,
        });

        log(`[electron] Starting bootstrap script on port ${port}...`);

        await new Promise<void>((resolve, reject) => {
            let bootstrapCompleted = false;
            let settled = false;
            const bootstrapProc = fork(bootstrapPath, [], {
                cwd: standaloneDir,
                env: createDesktopServerEnv({
                    childEnv,
                    userDataPath,
                    databasePath,
                    hostname,
                    port,
                    localRuntimeSecret,
                    logWarn,
                }),
                stdio: 'pipe',
            });

            console.log('[electron] bootstrapProc PID:', bootstrapProc.pid);
            console.log('[electron] bootstrapProc databasePath:', databasePath);

            const resolveOnce = () => {
                if (settled) return;
                settled = true;
                resolve();
            };

            const rejectOnce = (error: Error) => {
                if (settled) return;
                settled = true;
                reject(error);
            };

            bootstrapProc.stdout?.on('data', buf => {
                const output = String(buf).trimEnd();
                log('[bootstrap stdout]', output);
                if (output.includes('[bootstrap] completed')) {
                    bootstrapCompleted = true;
                    log('[electron] bootstrap completed, starting Next server');
                    resolveOnce();
                    if (bootstrapProc.exitCode === null && !bootstrapProc.killed) {
                        bootstrapProc.kill();
                    }
                }
            });
            bootstrapProc.stderr?.on('data', buf => logWarn('[bootstrap stderr]', String(buf).trimEnd()));

            bootstrapProc.on('error', error => {
                rejectOnce(new Error(`Failed to start bootstrap script: ${String(error)}`));
            });

            bootstrapProc.on('exit', (code, signal) => {
                if (bootstrapCompleted || code === 0) {
                    resolveOnce();
                    return;
                }
                rejectOnce(new Error(`Bootstrap script exited with code=${String(code)} signal=${String(signal)}`));
            });
        });

        nextProc = fork(serverPath, [], {
            cwd: standaloneDir,
            env: createDesktopServerEnv({
                childEnv,
                userDataPath,
                databasePath,
                hostname,
                port,
                localRuntimeSecret,
                logWarn,
            }),
            stdio: 'pipe',
        });

        if (appAgents) bindAppAgents(nextProc, appAgents);
        nextProc.stdout?.on('data', buf => log('[next stdout]', String(buf).trimEnd()));
        nextProc.stderr?.on('data', buf => logWarn('[next stderr]', String(buf).trimEnd()));

        const started = nextProc;
        nextProc.on('exit', (code, signal) => {
            logWarn('[electron] Next exited:', code, signal);
            if (nextProc !== started) return;
            const wasReady = Boolean(cachedServerUrl);
            nextProc = null;
            cachedServerUrl = null;
            localRuntimeCleanup?.();
            localRuntimeCleanup = null;
            if (wasReady) onUnexpectedExit?.();
        });

        log('[electron] Next running port:', port);

        await waitUntilReady(hostname, port);
        if (nextProc !== started) throw Error('Desktop server exited during startup.');
        if (portSelection.shouldPersist) {
            persistDesktopServerPort(userDataPath, port, logWarn);
        }

        const url = `http://${hostname}:${port}`;
        writeLocalRuntimeState({
            userDataPath,
            databasePath,
            baseUrl: url,
            secret: localRuntimeSecret,
            logWarn,
        });
        log('[electron] Next ready:', url);
        return url;
    }

    async function getAppUrl(): Promise<string> {
        if (cachedServerUrl) return cachedServerUrl;
        if (pendingServerUrlPromise) return pendingServerUrlPromise;

        if (isDev) {
            cachedServerUrl = process.env.ELECTRON_START_URL ?? 'http://localhost:3000';
            return cachedServerUrl;
        }

        pendingServerUrlPromise = (async () => {
            try {
                const url = await startStandaloneServer();
                cachedServerUrl = url;
                return url;
            } catch (error) {
                stopStandaloneServer();
                throw error;
            } finally {
                pendingServerUrlPromise = null;
            }
        })();

        return pendingServerUrlPromise;
    }

    return {
        getAppUrl,
        setAppAgents: (agents: AppAgents) => {
            appAgents = agents;
        },
        getRuntimeSecret: () => {
            // In development the separately started Next server has no Local Runtime state file.
            if (isDev && process.env.DORY_LOCAL_RUNTIME_SECRET) {
                const url = cachedServerUrl && URL.parse(cachedServerUrl);
                if (!url || !['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) return undefined;
                return process.env.DORY_LOCAL_RUNTIME_SECRET;
            }
            const state = readLocalRuntimeState(userDataPath, logWarn);
            return state?.baseUrl === cachedServerUrl ? state?.secret : undefined;
        },
        stopStandaloneServer,
    };
}

function ensureApiBaseUrl(value: string): string {
    return value.endsWith('/api') ? value : `${value}/api`;
}

function createDesktopServerEnv(options: DesktopServerEnvOptions): NodeJS.ProcessEnv {
    const desktopSecrets = ensureDesktopSecrets(options.userDataPath, options.logWarn);
    const dataPaths = resolveDesktopDataPaths(options.userDataPath);
    const env: NodeJS.ProcessEnv = {
        ...options.childEnv,
        DORY_RUNTIME: 'desktop',
        DORY_DISTRIBUTION: DISTRIBUTION,
        DORY_PROTOCOL_SCHEME: PROTOCOL,
        DB_TYPE: 'pglite',
        NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
        PORT: String(options.port),
        HOSTNAME: options.hostname,
        NODE_ENV: 'production',
        PGLITE_DB_PATH: options.databasePath,
        DORY_LOCAL_RUNTIME_OWNER: '1',
        DORY_LOCAL_RUNTIME_SECRET: options.localRuntimeSecret,
        DORY_DESKTOP_USER_DATA_PATH: options.userDataPath,
        DORY_ARTIFACTS_FILESYSTEM_DIR: dataPaths.artifacts,
        DORY_DEMO_RESOURCE_CACHE_DIR: dataPaths.demoResources,
        DORY_LOCAL_FILES_STORAGE_DIR: dataPaths.localFiles,
        BETTER_AUTH_SECRET: desktopSecrets.betterAuthSecret,
        DS_SECRET_KEY: desktopSecrets.dsSecretKey,
        NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED || '1',
    };

    if (isBetaDistribution && APP_BASE_URL) {
        const cloudApiBaseUrl = ensureApiBaseUrl(APP_BASE_URL);
        env.DORY_ELECTRON_ORIGIN = APP_BASE_URL;
        env.NEXT_PUBLIC_DORY_ELECTRON_ORIGIN = APP_BASE_URL;
        env.BETTER_AUTH_URL = APP_BASE_URL;
        env.DORY_CLOUD_API_URL = cloudApiBaseUrl;
        env.NEXT_PUBLIC_DORY_CLOUD_API_URL = cloudApiBaseUrl;
    }

    return env;
}

function loadStandaloneEnv(standaloneDir: string): NodeJS.ProcessEnv {
    const envFiles = [path.join(standaloneDir, 'apps/web/.env'), path.join(standaloneDir, 'apps/web/.env.local')];
    const loaded: NodeJS.ProcessEnv = {};

    for (const filePath of envFiles) {
        if (!fs.existsSync(filePath)) {
            continue;
        }

        Object.assign(loaded, parseDotEnv(fs.readFileSync(filePath, 'utf8')));
    }

    return loaded;
}

function getLocalRuntimeStatePath(userDataPath: string) {
    return path.join(userDataPath, LOCAL_RUNTIME_STATE_FILE_NAME);
}

function getLocalRuntimeLockPath(userDataPath: string) {
    return path.join(userDataPath, LOCAL_RUNTIME_LOCK_FILE_NAME);
}

function readLocalRuntimeState(userDataPath: string, logWarn: LogFn): LocalRuntimeState | null {
    const statePath = getLocalRuntimeStatePath(userDataPath);
    if (!fs.existsSync(statePath)) return null;

    try {
        const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<LocalRuntimeState>;
        if (parsed.version !== 1 || typeof parsed.baseUrl !== 'string' || typeof parsed.secret !== 'string' || typeof parsed.pid !== 'number') {
            return null;
        }
        return parsed as LocalRuntimeState;
    } catch (error) {
        logWarn('[electron] failed to read local runtime state:', error);
        return null;
    }
}

async function isLocalRuntimeHealthy(state: LocalRuntimeState): Promise<boolean> {
    try {
        const response = await fetch(`${state.baseUrl}/api/health`, {
            signal: AbortSignal.timeout(5000),
            redirect: 'error',
            headers: {
                [LOCAL_RUNTIME_SECRET_HEADER]: state.secret,
            },
        });
        if (!response.ok) return false;
        const payload = (await response.json()) as { ok?: unknown; protocolVersion?: unknown };
        return payload.ok === true && payload.protocolVersion === LOCAL_RUNTIME_PROTOCOL_VERSION;
    } catch {
        return false;
    }
}

async function findExistingLocalRuntime(userDataPath: string, databasePath: string, logWarn: LogFn): Promise<string | null> {
    const state = readLocalRuntimeState(userDataPath, logWarn);
    if (!state) return null;
    if (matchesDesktopRuntime(state, userDataPath, databasePath) && (await isLocalRuntimeHealthy(state))) {
        return state.baseUrl;
    }
    // A timeout during resume, or an unrelated CLI service, must never authorize stealing a live PGlite lock.
    if (runtimeOwnerAlive(state.pid)) throw Error('Another local runtime is using this workspace. Check its status before starting Dory.');

    try {
        fs.rmSync(getLocalRuntimeStatePath(userDataPath), { force: true });
        fs.rmSync(getLocalRuntimeLockPath(userDataPath), { force: true });
    } catch (error) {
        logWarn('[electron] failed to remove stale local runtime state:', error);
    }
    return null;
}

function writeLocalRuntimeState(input: { userDataPath: string; databasePath: string; baseUrl: string; secret: string; logWarn: LogFn }) {
    const state: LocalRuntimeState = {
        version: 1,
        protocolVersion: LOCAL_RUNTIME_PROTOCOL_VERSION,
        pid: process.pid,
        baseUrl: input.baseUrl,
        secret: input.secret,
        profile: 'desktop',
        dbType: 'pglite',
        userDataDir: input.userDataPath,
        pglitePath: input.databasePath,
        startedAt: new Date().toISOString(),
    };

    try {
        fs.mkdirSync(input.userDataPath, { recursive: true });
        fs.writeFileSync(getLocalRuntimeStatePath(input.userDataPath), JSON.stringify(state, null, 2), { mode: 0o600 });
    } catch (error) {
        input.logWarn('[electron] failed to write local runtime state:', error);
    }
}

function acquireLocalRuntimeOwnership(input: { userDataPath: string; databasePath: string; baseUrl: string; secret: string; logWarn: LogFn }) {
    const lockPath = getLocalRuntimeLockPath(input.userDataPath);
    const statePath = getLocalRuntimeStatePath(input.userDataPath);
    fs.mkdirSync(input.userDataPath, { recursive: true });

    let fd: number | null = null;
    try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
    } catch (error) {
        throw new Error(`Dory Local Runtime lock is already held: ${lockPath}`);
    }

    return () => {
        if (fd !== null) {
            try {
                fs.closeSync(fd);
            } catch {
                // Ignore cleanup failures during shutdown.
            }
            fd = null;
        }
        try {
            fs.rmSync(lockPath, { force: true });
            fs.rmSync(statePath, { force: true });
        } catch (error) {
            input.logWarn('[electron] failed to clean local runtime state:', error);
        }
    };
}

function parsePortValue(value: unknown): number | null {
    if (typeof value !== 'string' && typeof value !== 'number') return null;

    const port = typeof value === 'number' ? value : Number(value.trim());
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function getDesktopServerConfigPath(userDataPath: string) {
    return path.join(userDataPath, DESKTOP_SERVER_CONFIG_FILE_NAME);
}

function readPersistedDesktopServerPort(userDataPath: string, logWarn: LogFn): number | null {
    const filePath = getDesktopServerConfigPath(userDataPath);
    if (!fs.existsSync(filePath)) return null;

    try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { port?: unknown };
        return parsePortValue(raw?.port);
    } catch (error) {
        logWarn('[electron] failed to read desktop server config:', error);
        return null;
    }
}

function persistDesktopServerPort(userDataPath: string, port: number, logWarn: LogFn) {
    try {
        fs.mkdirSync(userDataPath, { recursive: true });
        fs.writeFileSync(
            getDesktopServerConfigPath(userDataPath),
            JSON.stringify(
                {
                    port,
                    updatedAt: new Date().toISOString(),
                },
                null,
                2,
            ),
            { mode: 0o600 },
        );
    } catch (error) {
        logWarn('[electron] failed to persist desktop server port:', error);
    }
}

function canListenOnPort(host: string, port: number): Promise<boolean> {
    return new Promise(resolve => {
        const server = net.createServer();

        server.once('error', () => resolve(false));

        server.listen(port, host, () => {
            server.close(() => resolve(true));
        });
    });
}

function findAvailablePort(host: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();

        server.listen(0, host, () => {
            const { port } = server.address() as AddressInfo;
            server.close(() => resolve(port));
        });

        server.on('error', reject);
    });
}

async function resolveDesktopServerPort(options: { childEnv: NodeJS.ProcessEnv; userDataPath: string; hostname: string; logWarn: LogFn }): Promise<DesktopServerPortSelection> {
    const envPort = parsePortValue(options.childEnv.DORY_DESKTOP_PORT);
    if (envPort) {
        if (await canListenOnPort(options.hostname, envPort)) {
            return { port: envPort, shouldPersist: false };
        }

        options.logWarn(`[electron] configured DORY_DESKTOP_PORT ${envPort} is unavailable; falling back to stored or ephemeral port`);
    } else if (options.childEnv.DORY_DESKTOP_PORT?.trim()) {
        options.logWarn('[electron] ignoring invalid DORY_DESKTOP_PORT:', options.childEnv.DORY_DESKTOP_PORT);
    }

    const persistedPort = readPersistedDesktopServerPort(options.userDataPath, options.logWarn);
    if (persistedPort) {
        if (await canListenOnPort(options.hostname, persistedPort)) {
            return { port: persistedPort, shouldPersist: false };
        }

        options.logWarn(`[electron] persisted desktop server port ${persistedPort} is unavailable; selecting a new ephemeral port`);
    }

    return {
        port: await findAvailablePort(options.hostname),
        shouldPersist: true,
    };
}

function isHttpReady(host: string, port: number): Promise<boolean> {
    return new Promise(resolve => {
        let settled = false;
        const settle = (ready: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ready);
        };

        const req = http.request({ host, port, path: '/', method: 'GET', timeout: 1000 }, res => {
            res.resume();
            settle(true);
        });

        req.once('timeout', () => {
            req.destroy();
            settle(false);
        });
        req.once('error', () => settle(false));
        req.end();
    });
}

async function waitUntilReady(host: string, port: number, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await isHttpReady(host, port)) return;
        await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`Next server HTTP startup timed out: ${host}:${port}`);
}
