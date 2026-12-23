import { z } from 'zod';
import { validBuildPath } from '@getdory/app-protocol';
import { MAX_BATCH_BYTES, MAX_BATCH_PARTS } from '@/lib/apps/import-upload';
import { importActor, permissions, type AppContext } from './service';

const batchHeader = z.strictObject({
    token: z.uuid(),
    parts: z
        .array(
            z.strictObject({
                path: z.string().refine(path => path === 'package.doryapp' || validBuildPath(path)),
                offset: z
                    .int()
                    .nonnegative()
                    .max(384 * 1024 * 1024),
                bytes: z.int().min(0).max(MAX_BATCH_BYTES),
            }),
        )
        .min(1)
        .max(MAX_BATCH_PARTS),
});

export async function handleAppUpload(ctx: AppContext, data: Buffer) {
    const actor = importActor(ctx, await permissions(ctx));
    const newline = data.indexOf(10);
    if (newline <= 0 || newline > 512 * 1024) throw Error('INVALID_REQUEST');
    let header: unknown;
    try {
        header = JSON.parse(data.toString('utf8', 0, newline));
    } catch {
        throw Error('INVALID_REQUEST');
    }
    const parsed = batchHeader.safeParse(header);
    let cursor = newline + 1;
    if (!parsed.success || parsed.data.parts.reduce((sum, part) => sum + part.bytes, 0) !== data.length - cursor) throw Error('INVALID_REQUEST');
    if (data.length - cursor > MAX_BATCH_BYTES) throw Error('MESSAGE_TOO_LARGE');
    const { token, parts } = parsed.data;
    for (const { path, offset, bytes } of parts) {
        await ctx.host.importChunk(token, path, offset, data.subarray(cursor, cursor + bytes), actor);
        cursor += bytes;
    }
}
