import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportEvidenceReference, ReportWorkspaceContext } from '@dory/shared/types/report-workspace';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import type { WebActionServices } from '@/lib/actions/server/types';
import { selectReportEvidence } from '@/lib/work-documents/workspace-evidence';

type Context = ActionContext<WebActionServices>;
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });

export async function loadReportEvidence(ctx: Context, reference: ReportEvidenceReference) {
    const target = { ...owner(ctx), documentId: reference.documentId };
    if (reference.publicationId) throw new DatabaseError('REPORT_VERSION_REMOVED', 410);
    const document = await ctx.services.db.workDocuments.getVersion({ ...target, revision: reference.revision });
    const evidence = selectReportEvidence(document, reference, ctx.userId);
    return { document, evidence };
}
export async function optionalArtifact(ctx: Context, artifactId: string, options?: { reportSource: boolean }) {
    try {
        return await ctx.services.db.artifacts.get({ ...owner(ctx), artifactId, reportSource: options?.reportSource });
    } catch (error) {
        if (error instanceof DatabaseError && [403, 404].includes(error.code)) return null;
        throw error;
    }
}
export async function reportWorkspaceContext(
    ctx: Context,
    reference: ReportEvidenceReference,
    working?: Pick<WorkDocumentView, 'id' | 'title' | 'revision' | 'chatId' | 'content'>,
): Promise<ReportWorkspaceContext> {
    // Only the authenticated editor action supplies its server-resolved working copy.
    if (working && (working.id !== reference.documentId || reference.publicationId)) throw new DatabaseError('Invalid working report.', 403);
    const { document, evidence } = working ? { document: working, evidence: selectReportEvidence(working, reference, ctx.userId) } : await loadReportEvidence(ctx, reference);
    let source: ReportWorkspaceContext['source'] = { kind: 'unavailable', reason: 'The original query source is unavailable.' };
    if (evidence.attachmentSource) source = { kind: 'attachment', dialect: 'duckdb' };
    else if (!evidence.pluginSource && evidence.connectionId && ctx.access.permissions.connection.read && (!ctx.access.sourceScope?.read || ctx.access.sourceScope.read.includes(evidence.connectionId))) {
        const connection = await ctx.services.db.connections.getById(ctx.organizationId, evidence.connectionId);
        if (connection) {
            const artifact = await optionalArtifact(ctx, reference.artifactId);
            const database = evidence.sourceDatabaseName ?? artifact?.resultSet?.sourceDatabaseName;
            // An expired legacy result must not silently run in a different default database.
            if (database !== undefined || artifact)
                source = {
                    kind: 'database',
                    connectionId: evidence.connectionId,
                    database: database ?? null,
                    ...(evidence.sourceSchemaName !== undefined ? { schema: evidence.sourceSchemaName } : {}),
                    dialect: connection.connection.type,
                };
            else source = { kind: 'unavailable', reason: 'The original database context is no longer available.' };
        }
    }
    return { reference, title: document.title, evidence, source };
}
