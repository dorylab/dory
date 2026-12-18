import { REMOTE_SQL_TIMEOUT_MS } from '@getdory/app-protocol';
import { contractDigest, deserializeArtifact, probeBackend, type BackendArtifact } from '@dory/app-host/backend';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import path from 'node:path';
import { manifestSchema, MAX_MESSAGE, type Manifest, type DevelopmentRevision, type DriverInvocationContext } from '@getdory/app-protocol';
import { checkSize, errorCode } from '@dory/app-host/runtime/wire';

const maxBuild = 64 * 1024 * 1024;
export type DevelopmentBuild = {
    backend?: BackendArtifact;
    diagnostics: DevelopmentRevision;
    project: string;
    manifest: Manifest;
    revision: number;
    assets: Map<string, Buffer>;
    update?: { type: 'dory:refresh'; revision: number; js: boolean; css: boolean };
};
type JsonRecord = Record<string, unknown>;
function record(value: unknown): value is JsonRecord {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function decodeBuild(message: JsonRecord): DevelopmentBuild {
    const { project, revision, assets, update } = message;
    if (
        typeof project !== 'string' ||
        !path.isAbsolute(project) ||
        project.length > 4096 ||
        /[\0\r\n]/.test(project) ||
        typeof revision !== 'number' ||
        revision < 0 ||
        !Number.isSafeInteger(revision) ||
        !record(assets)
    )
        throw new Error('INVALID_REQUEST');
    const manifest = manifestSchema.parse(message.manifest);
    const files = new Map<string, Buffer>();
    for (const [key, bytes] of Object.entries(assets)) {
        if (
            !key.startsWith('/') ||
            /^\/(?:backend|driver|fixtures|shared|node_modules)\//i.test(key) ||
            /\.(?:map|ts|tsx|pem|key|p12|pfx|node)$/i.test(key) ||
            key.length > 1024 ||
            /[\\\0?#]/.test(key) ||
            key
                .slice(1)
                .split('/')
                .some(part => !part || part.startsWith('.')) ||
            files.size >= 25000 ||
            typeof bytes !== 'string'
        )
            throw new Error('INVALID_REQUEST');
        const data = Buffer.from(bytes, 'base64');
        if (data.toString('base64') !== bytes) throw Error('INVALID_REQUEST');
        files.set(key, data);
    }
    for (const page of [manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))]) {
        if (!files.get(page + 'index.html')?.length) throw new Error('INVALID_REQUEST');
    }
    const diagnostics: DevelopmentRevision = { revision, frontendDigest: contractDigest(assets), manifestDigest: contractDigest(manifest) };
    const { buildDurationMs, driverDigest } = message;
    if (typeof buildDurationMs === 'number' && Number.isFinite(buildDurationMs) && buildDurationMs >= 0) diagnostics.buildDurationMs = buildDurationMs;
    // The development driver runs only in the CLI. Its reported revision can
    // invalidate a session but is never used as proof of trust.
    if (manifest.type === 'datasource' && typeof driverDigest === 'string' && /^[a-f0-9]{64}$/.test(driverDigest)) diagnostics.driverDigest = driverDigest;
    const build: DevelopmentBuild = { project, manifest, revision, assets: files, diagnostics };
    if (manifest.backend) {
        build.backend = deserializeArtifact(manifest, message.backend);
        diagnostics.backendDigest = build.backend.digest;
        diagnostics.contractDigest = contractDigest(build.backend.contract);
    } else if (message.backend !== undefined) throw Error('INVALID_BACKEND');
    for (const key of ['backendDigest', 'contractDigest'] as const) {
        if (message[key] !== undefined && message[key] !== diagnostics[key]) throw Error('INVALID_BACKEND');
    }
    if (record(update) && update.type === 'dory:refresh' && update.revision === revision) {
        build.update = { type: 'dory:refresh', revision, js: update.js === true, css: update.css === true };
    }
    return build;
}

export type DevelopmentChannel = {
    send: (type: 'accepted' | 'browser' | 'restartDriver') => void;
    request: (sessionId: string, method: string, params?: object, signal?: AbortSignal, context?: DriverInvocationContext) => Promise<unknown>;
    stop: () => void;
};

type Handlers = {
    build: (build: DevelopmentBuild, channel: DevelopmentChannel) => void;
    error: (message: string) => void;
    restart: () => void;
    disconnect: () => void;
};

export async function connectDevelopment(id: string, handlers: Handlers) {
    if (!process.getuid || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) throw new Error('INVALID_REQUEST');
    const uid = process.getuid();
    const directory = '/tmp/dory-app-' + uid;
    const file = directory + '/' + id + '.sock';
    const folder = await lstat(directory);
    const socket = await lstat(file);
    if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700 || !socket.isSocket() || socket.uid !== uid || (socket.mode & 0o777) !== 0o600)
        throw new Error('FORBIDDEN');
    attach(createConnection(file), id, handlers);
}

function attach(socket: Socket, session: string, handlers: Handlers) {
    const calls = new Map<string, (value?: unknown, error?: string) => void>();
    function write(message: object) {
        if (!socket.writable) throw new Error('SESSION_CLOSED');
        socket.write(JSON.stringify(message) + '\n');
    }
    const channel: DevelopmentChannel = {
        send: type => write({ type }),
        stop: () => {
            if (socket.writable) socket.end('{"type":"stop"}\n');
            socket.destroySoon();
        },
        request: (sessionId, method, params = {}, signal, context) =>
            new Promise((resolve, reject) => {
                signal?.throwIfAborted();
                if (calls.size >= 64) throw new Error('APP_BUSY');
                checkSize(params);
                const requestId = randomUUID();
                const finish = (value?: unknown, error?: string) => {
                    clearTimeout(timer);
                    calls.delete(requestId);
                    signal?.removeEventListener('abort', cancel);
                    if (error) {
                        const unknownWrite =
                            method === 'executeSql' &&
                            'readOnly' in params &&
                            params.readOnly === false &&
                            ['CANCELLED', 'QUERY_TIMEOUT', 'DRIVER_TIMEOUT', 'DRIVER_UNAVAILABLE', 'SESSION_CLOSED'].includes(error);
                        reject(new Error(unknownWrite ? 'SQL_OUTCOME_UNKNOWN' : error));
                    } else resolve(value);
                };
                function cancel() {
                    abort('CANCELLED');
                }
                function abort(reason: string) {
                    finish(undefined, reason);
                    if (socket.writable) write({ type: 'driver', sessionId, requestId: randomUUID(), method: 'cancel', params: { requestId } });
                }
                const timer = method === 'executeSql' ? setTimeout(() => abort('QUERY_TIMEOUT'), REMOTE_SQL_TIMEOUT_MS) : setTimeout(() => abort('DRIVER_TIMEOUT'), 30000);
                calls.set(requestId, finish);
                signal?.addEventListener('abort', cancel, { once: true });
                try {
                    write({ type: 'driver', sessionId, requestId, method, params, context });
                } catch {
                    finish(undefined, 'SESSION_CLOSED');
                }
            }),
    };

    // Build candidates may finish in a different order. Keep the last good
    // revision active until the newest candidate has passed its isolated probe.
    let candidate = -1;
    let healthy: string | undefined;
    async function stage(build: DevelopmentBuild) {
        if (build.revision <= candidate) return;
        candidate = build.revision;
        if (build.backend && build.backend.digest !== healthy) {
            try {
                await probeBackend(build.manifest, build.backend);
            } catch {
                if (build.revision === candidate && !socket.destroyed) handlers.error('INVALID_BACKEND');
                return;
            }
        }
        if (build.revision !== candidate || socket.destroyed) return;
        healthy = build.backend?.digest;
        handlers.build(build, channel);
        socket.setTimeout(0);
    }
    function receive(bytes: Buffer) {
        const input: unknown = JSON.parse(bytes.toString('utf8'));
        if (!record(input)) throw new Error('INVALID_REQUEST');
        if (input.type === 'build') {
            void stage(decodeBuild(input)).catch(() => socket.destroy());
        } else if (input.type === 'error' && typeof input.message === 'string') {
            handlers.error(input.message.slice(0, 4096));
        } else if (input.type === 'driverChanged') {
            handlers.restart();
        } else if (input.type === 'result' && typeof input.requestId === 'string') {
            const finish = calls.get(input.requestId);
            if (!finish) return;
            if (bytes.length > MAX_MESSAGE + 1024) return finish(undefined, 'MESSAGE_TOO_LARGE');
            finish(input.result, input.error ? errorCode(input.error) : undefined);
        } else throw new Error('INVALID_REQUEST');
    }

    socket.setTimeout(10000, () => socket.destroy());
    socket.on('connect', () => write({ type: 'connect', protocol: 1, session }));
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
        for (const finish of calls.values()) finish(undefined, 'SESSION_CLOSED');
        handlers.disconnect();
    });
    // Frame by bytes, including when a multibyte character straddles socket reads.
    let parts: Buffer[] = [];
    let size = 0;
    socket.on('data', (chunk: Buffer) => {
        while (chunk.length) {
            const newline = chunk.indexOf(10);
            const slice = newline < 0 ? chunk : chunk.subarray(0, newline);
            size += slice.length;
            if (size > maxBuild) return socket.destroy();
            parts.push(slice);
            if (newline < 0) return;
            try {
                receive(Buffer.concat(parts, size));
            } catch {
                socket.destroy();
                return;
            }
            parts = [];
            size = 0;
            chunk = chunk.subarray(newline + 1);
        }
    });
}
