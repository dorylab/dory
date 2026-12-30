import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { z } from 'zod';

import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { promptDraftSchema, type ChatMetadata } from '@/lib/chat-context/types';
import { mergeReportDraftContent, workingReport } from '@/lib/server/report-agent-draft';
import { insertAnswer, placeAnswer, selectedAnswerText } from '@/lib/server/report-answer';
import { resolveReportChatCharts } from '@/lib/server/report-chat-charts';
import { prepareWorkDraft, validateAnalysisScope } from '@/lib/server/work-documents';
import { assertProjectArtifact, assertProjectReport, loadProjectHistory } from '@/lib/server/work-project-context';
import { resolveWorkProject } from '@/lib/server/work-projects';
import { requireWorkReportStage, requireReportContentWrite } from '@/lib/server/work-report-rollout';
import { legacyToMdx, reportTagSource } from '@/lib/work-documents/report-core';

import { defineWebAction } from '../../define-web-action';
import { writeReport } from '../../policies';

const id = z.string().min(1).max(512);
export const addAnswerAction = defineWebAction({
    id: 'report.workspace.addAnswer',
    domain: 'report',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    scopes: ['query:write'],
    permissions: writeReport,
    actors: ['user'],
    inputSchema: z
        .object({
            operationId: z.string().uuid(),
            anchorId: id.optional(),
            selectedText: z.string().trim().min(1).max(24000).optional(),
            chatId: id,
            messageId: id,
            documentId: id,
            revision: z.number().int().positive(),
            workingDraft: promptDraftSchema.optional(),
            includeText: z.boolean(),
            chartIds: z.array(id).max(20),
        })
        .strict(),
    outputSchema: z.object({ documentId: id, draftRevision: z.number().int().positive() }),
    handler: async (ctx, input) => {
        requireWorkReportStage('P1');
        if (!ctx.access.permissions.work?.read || !ctx.access.permissions.report?.read || (input.chartIds.length && !ctx.access.permissions.artifact?.read))
            throw new DatabaseError('Report source unavailable.', 403);
        const owner = { organizationId: ctx.organizationId, userId: ctx.userId };
        const target = { ...owner, documentId: input.documentId };
        const db = ctx.services.db;
        const saved = await db.workDocuments.get(target);
        if (saved.revision !== input.revision || saved.archivedAt) throw new DatabaseError('Open the latest report to add an answer.', 409);
        const session = await db.chat.readSession({ ...owner, sessionId: input.chatId });
        if (!session || session.archivedAt || (session.projectId ?? null) !== (saved.scope.projectId ?? null)) throw new DatabaseError('Source conversation unavailable.', 403);
        const scope = session.projectId
            ? (await resolveWorkProject(db, owner, session.projectId, session.metadata?.projectSelection, saved.scope.projectRevision)).scope
            : await validateAnalysisScope(db, owner, saved.scope, 'report');
        const messages = session.projectId
            ? (await loadProjectHistory(db, owner, scope, input.messageId, input.chatId, ctx.access)).messages
            : await db.chat.listMessages({ ...owner, sessionId: input.chatId });
        const answer = messages.find(message => message.id === input.messageId && message.role === 'assistant');
        const meta = answer?.metadata as (ChatMetadata & { responseStatus?: string }) | undefined;
        if (!answer || (meta?.completion && meta.completion.status !== 'completed') || (meta?.responseStatus && meta.responseStatus !== 'completed'))
            throw new DatabaseError('The answer is no longer available.', 409);
        const fingerprint = createHash('sha256')
            .update(JSON.stringify([input.documentId, input.revision, input.chatId, input.messageId, input.includeText, input.selectedText, input.chartIds, input.anchorId]))
            .digest('hex');
        const receipt = (current: Awaited<ReturnType<typeof db.workDocuments.currentWorkingDraft>>) => {
            const previous = current?.state.answerImports?.find(entry => entry.operationId === input.operationId);
            if (!current || !previous) return;
            if (previous.fingerprint !== fingerprint) throw new DatabaseError('Operation already used for another answer.', 409);
            return { documentId: current.documentId, draftRevision: current.revision };
        };
        const replay = async () => receipt(await db.workDocuments.currentWorkingDraft({ ...target, revision: saved.revision }));
        const working = await workingReport(db, owner, saved, input.workingDraft).catch(async error => {
            if (error instanceof DatabaseError && error.code === 409) {
                const retry = await replay();
                if (retry) return retry;
            }
            throw error;
        });
        if ('draftRevision' in working) return working;
        const { draft, document } = working;
        const retry = receipt(draft);
        if (retry) return retry;
        await assertProjectReport(db, owner, scope, document, session.id);
        // Reconstruct the requested chart only from this assistant message, including its persisted display overrides.
        const chartIds = [...new Set(input.chartIds)];
        const tags = chartIds.map(callId => '![chart](dory://chart/' + encodeURIComponent(callId) + ')').join('\n\n');
        const charts = resolveReportChatCharts(tags, [], [answer], true, document.content.evidence, normalizeLocale(ctx.locale));
        if (charts.visuals.length !== chartIds.length) throw new DatabaseError('A selected chart or its source is unavailable.', 409);
        for (const visual of charts.visuals) {
            const artifact = await db.artifacts.get({ ...owner, artifactId: visual.evidenceId, chatId: session.id });
            if (artifact.status !== 'ready') throw new DatabaseError('Report source unavailable.', 409);
            await assertProjectArtifact(db, owner, scope, artifact);
        }
        // No client text, rows, SQL, MDX or arbitrary evidence links are accepted.
        const text = input.includeText
            ? getChatResponseText(answer.parts)
                  .replace(/!\[[^\]]*\]\(dory:\/\/chart\/[^)]*\)/g, '')
                  .replace(/!?\[([^\]]*)\]\(dory:\/\/[^)]*\)/g, '$1')
                  .trim()
            : '';
        const prose = text ? legacyToMdx(selectedAnswerText(text, input.selectedText), []).trim() : '';
        const additions = charts.visuals.map(item => {
            if (!document.content.visuals.some(previous => previous.id === item.id)) return item;
            const id = item.id + '-' + input.operationId;
            const source = charts.charts.get(item.id);
            if (source) charts.charts.set(id, source);
            return { ...item, id };
        });
        const section = [prose, ...additions.map(reportTagSource)].filter(Boolean).join('\n\n');
        if (!section) throw new DatabaseError('Select an answer or a new chart to add.', 400);
        const body = insertAnswer(document.content, section, input.anchorId);
        const { update } = await prepareWorkDraft(
            db,
            {
                ...target,
                expectedRevision: saved.revision,
                source: 'user',
                scope,
                locale: normalizeLocale(ctx.locale),
                draft: {
                    title: document.title,
                    format: 'restricted-mdx',
                    markdown: body,
                    body,
                    visuals: [...document.content.visuals, ...additions],
                    status: 'draft',
                },
            },
            document,
            charts,
        );
        if (update.content.diagnostics?.length) throw new DatabaseError('The answer cannot be added to this report.', 400);
        placeAnswer(document.content, update.content, input.anchorId);
        requireReportContentWrite(saved.content, update.content, owner.organizationId);
        const state = mergeReportDraftContent(draft.state, update.content, update.title);
        state.answerImports = [...(state.answerImports ?? []).slice(-99), { operationId: input.operationId, fingerprint }];
        try {
            const next = await db.workDocuments.saveWorkingDraft({
                ...target,
                baseRevision: draft.baseRevision,
                expectedDraftRevision: draft.revision,
                revision: saved.revision,
                state,
            });
            return { documentId: next.documentId, draftRevision: next.revision };
        } catch (error) {
            if (error instanceof DatabaseError && error.code === 409) {
                const concurrent = await replay();
                if (concurrent) return concurrent;
            }
            throw error;
        }
    },
});
