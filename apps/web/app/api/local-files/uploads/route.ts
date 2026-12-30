import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { ErrorCodes } from '@dory/shared/errors';
import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import { ResponseUtil } from '@/lib/result';
import { cancelUpload, commitInput, commitUpload, lockUpload, previewUpload, uploadState } from '@/lib/local-files/uploads';
import type { LocalFilesContext } from '@/lib/local-files/service';

export const runtime = 'nodejs';

function uploadRoute(action: (ctx: LocalFilesContext, req: Request) => Promise<unknown>) {
    return withOrganizationMember(async ({ db, userId, organizationId, req }) => {
        try {
            if (req.headers.get('x-dory-upload') !== '1') throw new DatabaseError('Invalid upload request.', 400);
            return NextResponse.json(ResponseUtil.success(await action({ db, userId, organizationId }, req)), { headers: { 'Cache-Control': 'no-store' } });
        } catch (error) {
            // Native reader errors can contain private paths or sample rows.
            const status = error instanceof DatabaseError && [400, 403, 409, 413, 415].includes(error.code) ? error.code : 400;
            const message = error instanceof DatabaseError && error.code === status ? error.message : 'Could not process this file. Check the format and selected tables.';
            return NextResponse.json(ResponseUtil.error({ code: status === 403 ? ErrorCodes.FORBIDDEN : ErrorCodes.VALIDATION_ERROR, message }), { status });
        }
    });
}

export const POST = uploadRoute(async (ctx, req) => {
    if (!req.body) throw new DatabaseError('Select a file.', 400);
    return previewUpload(ctx, {
        fileName: decodeURIComponent(req.headers.get('x-file-name') ?? ''),
        connectionId: z
            .string()
            .uuid()
            .optional()
            .parse(req.headers.get('x-upload-target') ?? undefined),
        body: Readable.fromWeb(req.body as ReadableStream<Uint8Array>),
        signal: req.signal,
    });
});
export const PUT = uploadRoute(async (ctx, req) => commitUpload(ctx, commitInput.parse(await req.json()), req.signal));
export const DELETE = uploadRoute(async (ctx, req) => cancelUpload(ctx, z.string().uuid().parse(req.headers.get('x-upload-id'))));
export const GET = uploadRoute(async (ctx, req) => uploadState(ctx, z.string().uuid().parse(req.headers.get('x-upload-target'))));
export const PATCH = uploadRoute(async (ctx, req) => {
    const { connectionId, generation, locked } = z
        .object({ connectionId: z.string().uuid(), generation: z.number().int().positive(), locked: z.boolean() })
        .strict()
        .parse(await req.json());
    return lockUpload(ctx, connectionId, generation, locked);
});
