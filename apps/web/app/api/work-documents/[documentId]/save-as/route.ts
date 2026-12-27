import type { NextRequest } from 'next/server';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';

import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import { saveReportAs } from '@/lib/server/report-save-as';

export async function POST(req: NextRequest, context: { params: Promise<{ documentId: string }> }) {
    if (req.headers.get('content-type')?.split(';')[0].toLowerCase() !== 'application/json') return Response.json({ error: 'Expected JSON.' }, { status: 415 });
    const { documentId } = await context.params;
    return withOrganizationMember(async ({ db, access }) => {
        try {
            const document = await saveReportAs(db, access, documentId, await req.json());
            return Response.json({ document }, { status: 201 });
        } catch (error) {
            if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ error: 'Invalid report copy request.' }, { status: 400 });
            if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
            return Response.json({ error: 'Could not copy the report.' }, { status: 500 });
        }
    })(req);
}
