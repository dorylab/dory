import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { and, eq, isNull } from 'drizzle-orm';

import { workDocuments, workDocumentVersions } from '../../schemas/work-documents';
import { historyOwner } from '../organization/history-access';

export type ShareOwner = { organizationId: string; userId: string };
export type SourceVersion = ShareOwner & { documentId: string; revision: number };

/** Archive, publication and upload reservation must serialize on this row. Never perform network I/O while holding it. */
export async function lockReportSource(tx: Pick<PostgresDBClient, 'select'>, input: SourceVersion) {
    const [source] = await tx
        .select({ id: workDocuments.id })
        .from(workDocuments)
        .innerJoin(workDocumentVersions, eq(workDocumentVersions.documentId, workDocuments.id))
        .where(
            and(
                eq(workDocuments.id, input.documentId),
                historyOwner(workDocuments, input.userId),
                eq(workDocuments.organizationId, input.organizationId),
                isNull(workDocuments.archivedAt),
                eq(workDocumentVersions.revision, input.revision),
                eq(workDocumentVersions.status, 'ready'),
            ),
        )
        .for('update', { of: [workDocuments, workDocumentVersions] });
    if (!source) throw new DatabaseError('Report unavailable.', 404);
}
