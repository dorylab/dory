import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { detectSourceType } from '@dory/files';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newTokenId } from '@dory/shared/id';
import { getImportConfig } from '@/lib/server/imports/config';
import { HashAndLimitTransform } from '@/lib/server/imports/upload-meter';

const lifetime = 15 * 60_000;
const ticket = z.object({
    organizationId: z.string(),
    userId: z.string(),
    memberId: z.string(),
    connectionId: z.string().optional(),
    generation: z.number().optional(),
    fileName: z
        .string()
        .min(1)
        .max(255)
        .refine(name => !name.includes('/') && !name.includes('\\') && [...name].every(character => character.charCodeAt(0) >= 32)),
    expiresAt: z.number(),
});
type Ticket = z.infer<typeof ticket>;
const root = () => path.join(getImportConfig().tempDir, 'local-file-uploads');
const filePath = (directory: string, name: string) => path.join(directory, 'source' + path.extname(name).toLowerCase());
const clean = (directory: string) => rm(directory, { recursive: true, force: true }).catch(() => console.warn('Pending file upload cleanup'));

// Claimed uploads may still be processing on another worker. Give them a
// longer grace period than abandoned previews.
export async function sweepUploads(deletedOrganizationId?: string) {
    const base = root();
    await mkdir(base, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(base, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9-]{36}(?:\.processing)?$/.test(entry.name)) continue;
        const dir = path.join(base, entry.name);
        const info = await stat(dir).catch(() => null);
        if (!info) continue;
        if (entry.name.endsWith('.processing')) {
            if (info.mtimeMs + 24 * 60 * 60_000 < Date.now()) await clean(dir);
            continue;
        }
        const pending = await readFile(path.join(dir, 'ticket.json'), 'utf8')
            .then(raw => ticket.parse(JSON.parse(raw)))
            .catch(() => null);
        const expired = pending ? pending.expiresAt <= Date.now() : info.mtimeMs + lifetime * 2 < Date.now();
        if (expired || (deletedOrganizationId && pending?.organizationId === deletedOrganizationId)) await clean(dir);
    }
}

export async function stageUpload<T>(input: Omit<Ticket, 'expiresAt'>, body: Readable, signal: AbortSignal, inspect: (file: string, uploadId: string) => Promise<T>) {
    const details = ticket.parse({ ...input, expiresAt: Date.now() + lifetime });
    try {
        detectSourceType(details.fileName);
    } catch {
        throw new DatabaseError('Unsupported file type.', 415);
    }
    await mkdir(root(), { recursive: true, mode: 0o700 });
    const uploadId = newTokenId();
    const directory = path.join(root(), uploadId);
    await mkdir(directory, { mode: 0o700 });
    try {
        const file = filePath(directory, details.fileName);
        const meter = new HashAndLimitTransform(getImportConfig().maxFileBytes);
        await pipeline(body, meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.any([signal, AbortSignal.timeout(lifetime)]) });
        if (!meter.bytes) throw new DatabaseError('The file is empty.', 400);
        const result = await inspect(file, uploadId);
        signal.throwIfAborted();
        details.expiresAt = Date.now() + lifetime;
        await writeFile(path.join(directory, 'ticket.json'), JSON.stringify(details), { mode: 0o600, flag: 'wx' });
        setTimeout(() => void clean(directory), lifetime).unref();
        return result;
    } catch (error) {
        await clean(directory);
        if (error instanceof Error && error.message === 'IMPORT_FILE_TOO_LARGE') throw new DatabaseError('File exceeds the import size limit.', 413);
        throw error;
    }
}

export async function consumeUpload<T>(actor: { organizationId: string; userId: string }, uploadId: string, action: (info: Ticket, file: string) => Promise<T>) {
    const dir = path.join(root(), z.string().uuid().parse(uploadId));
    const record = path.join(dir, 'ticket.json');
    const expired = () => new DatabaseError('Select the file again. This upload is no longer available.', 409);
    const info = ticket.parse(
        JSON.parse(
            await readFile(record, 'utf8').catch(() => {
                throw expired();
            }),
        ),
    );
    if (info.userId !== actor.userId || info.organizationId !== actor.organizationId) throw new DatabaseError('File upload access denied.', 403);
    // A single atomic claim across workers bounds retries to one publication.
    // The expiration timer can only remove the unclaimed directory.
    const claimed = dir + '.processing';
    await rename(dir, claimed).catch(() => {
        throw expired();
    });
    try {
        if (Date.now() >= info.expiresAt) throw expired();
        return await action(info, filePath(claimed, info.fileName));
    } finally {
        await clean(claimed);
    }
}
