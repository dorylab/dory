import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LocalCandidate, LocalImportKind } from '@getdory/app-protocol';
import type { ImportActor } from '../client.js';
import { extractArchive, validateLocalPath, verifyLocal } from './archive.js';
import type { Target } from './catalog.js';

const MiB = 1024 * 1024;
const archiveName = 'package.doryapp';
const lifetime = 10 * 60 * 1000;
type Stage = {
    owner: string;
    kind: LocalImportKind;
    dir: string;
    incoming: string;
    names: Set<string>;
    current?: string;
    next: number;
    total: number;
    timer: NodeJS.Timeout;
    controller: AbortController;
    busy: boolean;
    prepared?: LocalCandidate;
};

function owner(actor: ImportActor) {
    if (!actor?.loginId || !actor.userId || !actor.organizationId) throw new Error('FORBIDDEN');
    return JSON.stringify([actor.loginId, actor.userId, actor.organizationId]);
}

async function cleanup(stage: Stage) {
    await rm(stage.dir, { recursive: true, force: true }).catch(() => {});
}

// No client-supplied absolute paths or mutable source directories reach the installer.
// A token starts writable, is sealed by prepare(), and is consumed once by claim().
export class LocalImports {
    private readonly pending = new Map<string, Stage>();

    constructor(
        private readonly root: string,
        private readonly target?: Target,
    ) {}

    async start(kind: LocalImportKind, actor: ImportActor) {
        if (kind !== 'folder' && kind !== 'archive') throw new Error('INVALID_REQUEST');
        const key = owner(actor);
        if (this.pending.size >= 4) throw new Error('APP_BUSY');
        const token = randomUUID();
        const dir = path.join(this.root, 'local-' + token);
        const stage: Stage = {
            owner: key,
            kind,
            dir,
            incoming: path.join(dir, 'app'),
            names: new Set(),
            total: 0,
            next: 0,
            busy: true,
            controller: new AbortController(),
            timer: setTimeout(() => void this.discard(token), lifetime).unref(),
        };
        this.pending.set(token, stage);
        try {
            await mkdir(stage.incoming, { recursive: true, mode: 0o700 });
            stage.busy = false;
            return token;
        } catch {
            stage.busy = false;
            await this.discard(token);
            throw new Error('APP_INSTALL_FAILED');
        }
    }

    private get(token: string, actor: ImportActor) {
        const stage = this.pending.get(token);
        if (!stage || stage.owner !== owner(actor)) throw new Error('IMPORT_EXPIRED');
        if (stage.busy) throw new Error('APP_BUSY');
        return stage;
    }

    private async discard(token: string) {
        const stage = this.pending.get(token);
        if (!stage) return;
        this.pending.delete(token);
        clearTimeout(stage.timer);
        stage.controller.abort();
        if (!stage.busy) await cleanup(stage);
    }

    async cancel(token: string, actor: ImportActor) {
        if (this.pending.get(token)?.owner !== owner(actor)) throw new Error('IMPORT_EXPIRED');
        await this.discard(token);
    }

    private async write<T>(token: string, actor: ImportActor, action: (stage: Stage) => Promise<T>) {
        const stage = this.get(token, actor);
        if (stage.prepared) throw new Error('INVALID_REQUEST');
        stage.busy = true;
        try {
            const result = await action(stage);
            if (stage.controller.signal.aborted) throw new Error('IMPORT_EXPIRED');
            stage.timer.refresh();
            return result;
        } catch (err) {
            await this.discard(token);
            if (err instanceof Error && ['LOCAL_BUILD_REQUIRED', 'LOCAL_ID_REQUIRED', 'INCOMPATIBLE', 'IMPORT_EXPIRED'].includes(err.message)) throw err;
            throw new Error('VERIFICATION_FAILED');
        } finally {
            stage.busy = false;
            if (stage.controller.signal.aborted) await cleanup(stage);
        }
    }

    private async append(stage: Stage, name: string, offset: number, bytes: Uint8Array) {
        if (stage.controller.signal.aborted || !(bytes instanceof Uint8Array) || bytes.length > 2 * MiB || typeof name !== 'string') throw new Error('INVALID_REQUEST');
        const archive = stage.kind === 'archive';
        if (archive) {
            if (name !== archiveName) throw new Error('INVALID_REQUEST');
        } else validateLocalPath(name);
        const file = path.join(archive ? stage.dir : stage.incoming, name);
        if (offset === 0) {
            const normalized = name.normalize('NFC').toLowerCase();
            if (stage.names.has(normalized) || stage.names.size >= 25000) throw new Error('VERIFICATION_FAILED');
            stage.names.add(normalized);
            stage.current = name;
            stage.next = 0;
            await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        }
        if (stage.current !== name || stage.next !== offset || (offset > 0 && !bytes.length)) throw new Error('INVALID_REQUEST');
        stage.next += bytes.length;
        stage.total += bytes.length;
        if (stage.next > 384 * MiB || stage.total > (archive ? 256 : 640) * MiB) throw new Error('VERIFICATION_FAILED');
        await writeFile(file, bytes, { mode: 0o600, flag: offset ? 'a' : 'wx' });
    }

    chunk(token: string, name: string, offset: number, bytes: Uint8Array, actor: ImportActor) {
        return this.write(token, actor, stage => this.append(stage, name, offset, bytes));
    }

    // Desktop only. Inspect just the build output when selecting a source checkout.
    async pick(kind: LocalImportKind, selected: string, actor: ImportActor) {
        const token = await this.start(kind, actor);
        await this.write(token, actor, async stage => {
            if ((await lstat(selected)).isSymbolicLink()) throw new Error('VERIFICATION_FAILED');
            const root = await realpath(selected);
            if (root.split(path.sep).some(part => /\.asar$/i.test(part))) throw new Error('VERIFICATION_FAILED');
            const copy = async (source: string, name: string) => {
                const info = await lstat(source);
                if (!info.isFile() || info.nlink !== 1 || info.size > (kind === 'archive' ? 256 : 384) * MiB || (await realpath(source)) !== source)
                    throw new Error('VERIFICATION_FAILED');
                const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    const current = await handle.stat();
                    if (current.dev !== info.dev || current.ino !== info.ino) throw new Error('VERIFICATION_FAILED');
                    let offset = 0;
                    for await (const bytes of handle.createReadStream({ highWaterMark: MiB, autoClose: false })) {
                        await this.append(stage, name, offset, bytes);
                        offset += bytes.length;
                    }
                    if (offset !== info.size) throw new Error('VERIFICATION_FAILED');
                    if (!offset) await this.append(stage, name, 0, new Uint8Array());
                } finally {
                    await handle.close();
                }
            };
            if (kind === 'archive') {
                if (!root.toLowerCase().endsWith('.doryapp')) throw new Error('INVALID_REQUEST');
                return copy(root, archiveName);
            }
            const nested = path.join(root, '.dory/build');
            const source = existsSync(nested) ? nested : root;
            if (existsSync(path.join(source, 'dory.config.json')) || !existsSync(path.join(source, 'dory.manifest.json')) || !existsSync(path.join(source, 'frontend/out')))
                throw new Error('LOCAL_BUILD_REQUIRED');
            let count = 0;
            const walk = async (directory: string) => {
                if ((await realpath(directory)) !== directory) throw new Error('VERIFICATION_FAILED');
                for (const item of await readdir(directory, { withFileTypes: true })) {
                    const file = path.join(directory, item.name);
                    const name = path.relative(source, file).split(path.sep).join('/');
                    if (++count > 25000 || name.length > 1024 || name.split('/').length > 48 || item.isSymbolicLink() || /\.asar$/i.test(item.name))
                        throw new Error('VERIFICATION_FAILED');
                    // Match the package builder and browser folder picker.
                    if (item.name.startsWith('.') || item.name.endsWith('.map')) continue;
                    if (item.isDirectory()) {
                        if (directory === source && !['assets', 'backend', 'driver', 'frontend'].includes(item.name)) throw new Error('VERIFICATION_FAILED');
                        await walk(file);
                    } else {
                        validateLocalPath(name);
                        await copy(file, name);
                    }
                }
            };
            await walk(source);
        });
        return this.prepare(token, actor);
    }

    prepare(token: string, actor: ImportActor) {
        return this.write(token, actor, async stage => {
            if (stage.kind === 'archive') await extractArchive(path.join(stage.dir, archiveName), stage.incoming, stage.controller.signal);
            const { manifest, icon, contentSha256 } = await verifyLocal(stage.incoming, this.target);
            stage.prepared = { token, manifest, icon, contentSha256 };
            return structuredClone(stage.prepared);
        });
    }

    candidate(token: string, actor: ImportActor) {
        const app = this.get(token, actor).prepared;
        if (!app) throw new Error('INVALID_REQUEST');
        return app;
    }

    claim(token: string, actor: ImportActor) {
        const stage = this.get(token, actor);
        if (!stage.prepared) throw new Error('INVALID_REQUEST');
        clearTimeout(stage.timer);
        this.pending.delete(token);
        return { candidate: stage.prepared, incoming: stage.incoming, cleanup: () => cleanup(stage) };
    }
}
