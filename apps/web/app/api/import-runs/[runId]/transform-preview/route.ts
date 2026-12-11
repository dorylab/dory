import { NextResponse } from 'next/server';

import { ResponseUtil } from '@/lib/result';
import { previewImportRunTransform } from '@/lib/server/imports/service';

import { importErrorResponse, withImportAccess } from '../../utils';

export const runtime = 'nodejs';

export const POST = withImportAccess(async ({ db, organizationId, req }) => {
    try {
        const payload = await req.json();
        const runId = runIdFromRequest(req);
        return NextResponse.json(ResponseUtil.success(await previewImportRunTransform(db, { organizationId, runId, plan: payload.plan ?? payload })));
    } catch (error) {
        return importErrorResponse(error);
    }
});

function runIdFromRequest(req: Request) {
    const parts = new URL(req.url).pathname.split('/').filter(Boolean);
    return decodeURIComponent(parts[parts.indexOf('import-runs') + 1] ?? '');
}
