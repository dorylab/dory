import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { includesSources } from '@dory/shared/types/source-scope';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const runtime = 'nodejs';

export const GET = withOrganizationPermission('workspace.read', async ({ access, req, db, organizationId, userId }) => {
    const params = req.nextUrl.searchParams;
    const resultSetId = params.get('resultSetId');
    const column = params.get('column');
    const ordinal = params.get('ordinal');
    if (!resultSetId || !column || !ordinal || !/^\d+$/.test(ordinal) || !Number.isSafeInteger(Number(ordinal))) return new Response(null, { status: 400 });
    if (access?.sourceScope && !includesSources(access.sourceScope, await db.organizations.resultSourceIds(organizationId, 'result', resultSetId)))
        return new Response(null, { status: 403 });
    const bytes = await db.resultSets.readCell({ organizationId, userId, resultSetId, ordinal: Number(ordinal), column }).catch(error => {
        if (error instanceof DatabaseError && (error.code === 403 || error.code === 404)) return null;
        throw error;
    });
    if (!bytes) return new Response(null, { status: 404 });
    return new Response(bytes as BodyInit, {
        headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(bytes.byteLength),
            'Content-Disposition': 'attachment',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
        },
    });
});
