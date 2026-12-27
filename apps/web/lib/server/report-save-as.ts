import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { resolveProjectSelection } from '@dory/shared/utils/work-project';
import { z } from 'zod';

import type { OrganizationAccess } from '@/lib/server/authz';
import { assertProjectReport } from '@/lib/server/work-project-context';
import { analysisScopeSchema } from '@/lib/work-documents/schema';

const copyRequest = z
    .object({
        revision: z.number().int().positive(),
        title: z.string().trim().min(1).max(160),
        requestId: z.string().uuid(),
        chatId: z.string().trim().min(1).max(512).optional(),
    })
    .strict();

export async function saveReportAs(db: DBService, access: OrganizationAccess | null, documentId: string, body: unknown) {
    requireWorkReportStage('P1');
    if (!access?.isMember || !access.permissions.report?.read || !access.permissions.report.write) throw new DatabaseError('Report edit access required.', 403);
    const { organizationId, userId } = access;
    const owner = { organizationId, userId };
    const input = copyRequest.parse(body);
    if (input.chatId) {
        if (!access.permissions.work?.read || !access.permissions.work.write) throw new DatabaseError('Work access denied.', 403);
        const chat = await db.chat.readSession({ ...owner, sessionId: input.chatId });
        if (!chat || chat.archivedAt || chat.type !== 'global') throw new DatabaseError('Work unavailable.', 403);
        if (chat.projectId) {
            // Check the saved selection using local metadata only. Copying never opens a source connection.
            const project = await db.workProjects.get({ ...owner, projectId: chat.projectId });
            const selection = analysisScopeSchema.parse(chat.metadata?.projectSelection ?? { connectionIds: [] });
            const context = z.object({ projectContextId: z.string() }).safeParse(chat.metadata?.analysisScope);
            const scope = { ...resolveProjectSelection(project, selection), projectId: project.id, projectContextId: context.data?.projectContextId };
            const source = await db.workDocuments.getVersion({ ...owner, documentId, revision: input.revision });
            await assertProjectReport(db, owner, scope, source, chat.id);
        }
    }
    const {
        creationKey: _key,
        userId: _user,
        organizationId: _organization,
        sourceHistory: _history,
        ...copy
    } = await db.workDocuments.saveAs({
        ...owner,
        documentId,
        ...input,
    });
    return copy;
}
