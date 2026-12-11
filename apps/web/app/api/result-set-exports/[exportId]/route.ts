import { includesSources } from '@dory/shared/types/source-scope';
import { Readable } from 'node:stream';

import { NextResponse } from 'next/server';

import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const runtime = 'nodejs';

export const GET = withOrganizationPermission('exports.run', async ({ access, req, db, organizationId, userId }) => {
    const exportId = decodeURIComponent(req.nextUrl.pathname.split('/').filter(Boolean).pop() ?? '');
    if (typeof exportId !== 'string' || !exportId) {
        return NextResponse.json({ error: 'Missing export id.' }, { status: 400 });
    }

    if (access?.sourceScope && !includesSources(access.sourceScope, await db.organizations.resultSourceIds(organizationId, 'export', exportId)))
        return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    const exportObject = await db.resultSets.openExport({ organizationId, userId, exportId });
    const body = exportObject.stream instanceof Readable ? Readable.toWeb(exportObject.stream) : exportObject.stream;
    const headers = new Headers({
        'Content-Type': exportObject.contentType,
        'Content-Disposition': `attachment; filename="${exportObject.fileName.replace(/"/g, '')}"`,
    });
    if (typeof exportObject.byteSize === 'number') {
        headers.set('Content-Length', String(exportObject.byteSize));
    }

    return new Response(body as BodyInit, { headers });
});
