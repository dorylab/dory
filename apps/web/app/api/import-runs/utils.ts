import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { includesSources } from '@dory/shared/types/source-scope';
import { X_CONNECTION_ID_KEY } from '@/app/config/app';

export function withImportAccess(handler: Parameters<typeof withOrganizationPermission>[1]) {
    return withOrganizationPermission('imports.run', async ctx => {
        if (ctx.access?.sourceScope) {
            const match = ctx.req.nextUrl.pathname.match(/\/import-runs\/([^/]+)/);
            const ids = match ? [(await ctx.db.importRuns.get(ctx.organizationId, decodeURIComponent(match[1])))?.connectionId] : [ctx.req.headers.get(X_CONNECTION_ID_KEY)];
            const header = ctx.req.headers.get(X_CONNECTION_ID_KEY);
            if (header) ids.push(header);
            if (!includesSources(ctx.access.sourceScope, ids, ctx.req.method === 'GET' ? 'read' : 'write')) return Response.json({ message: 'Forbidden' }, { status: 403 });
        }
        return handler(ctx);
    });
}

import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { ErrorCodes } from '@dory/shared/errors';

import { ImportServiceError } from '@/lib/server/imports/service';

export function importErrorResponse(error: unknown) {
    if (error instanceof ZodError) {
        return NextResponse.json(
            {
                code: ErrorCodes.VALIDATION_ERROR,
                message: 'Invalid import request',
                importCode: 'IMPORT_VALIDATION_ERROR',
                details: error.issues,
            },
            { status: 400 },
        );
    }
    if (error instanceof ImportServiceError) {
        return NextResponse.json(
            {
                code: error.status === 404 ? ErrorCodes.NOT_FOUND : error.status === 401 ? ErrorCodes.UNAUTHORIZED : ErrorCodes.VALIDATION_ERROR,
                message: error.message,
                importCode: error.code,
                details: error.details,
            },
            { status: error.status },
        );
    }
    throw error;
}
