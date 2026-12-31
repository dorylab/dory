import { routing, type Locale } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';
import type { DBService } from '@dory/database';
import type { ChatSessionRecord } from '@dory/shared';
import type { AgentWorkOutput, AgentWorkSummary } from '@dory/shared/types/agent-work';
import { z } from 'zod';

import { displayWorkTitle } from '@/lib/work-documents/work-title';
import { searchWorks, workActivity, workCounts } from '@/lib/work-documents/work-summary';

type WorkOwner = { organizationId: string; userId: string };
const pageSize = 30;
const recentCursor = z.object({ updatedAt: z.iso.datetime(), id: z.string().min(1) });

export function parseRecentCursor(value: string | null) {
    if (!value || value.length > 2048) return null;
    try {
        return recentCursor.parse(JSON.parse(value));
    } catch {
        return null;
    }
}

function agentSession(item: ChatSessionRecord) {
    return {
        id: item.id,
        title: displayWorkTitle(item),
        type: item.type,
        connectionId: item.connectionId,
        activeDatabase: item.activeDatabase,
        workModelConfigId: item.settings?.workModelConfigId ?? null,
        workModelId: item.settings?.workModelId ?? null,
        workReasoningEffort: item.settings?.workReasoningEffort ?? null,
        projectId: item.projectId ?? null,
        projectSelection: item.metadata?.projectSelection ?? null,
        projectRevision: item.metadata?.projectRevision ?? null,
        scope: item.metadata?.analysisScope ?? null,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        lastMessageAt: item.lastMessageAt,
    };
}

export async function listRecentWorks(db: DBService, owner: WorkOwner, locale: Locale, before?: z.infer<typeof recentCursor>) {
    const [page, sidebar] = await Promise.all([
        db.chat.listRecentWorkSessions(owner, pageSize, before),
        // Folder contents and pins stay accessible independently of the Recents cursor.
        before ? [] : db.chat.listSessions({ ...owner, type: 'global', sidebarOnly: true }),
    ]);
    const sessions = [...new Map([...sidebar, ...page.sessions].map(item => [item.id, item])).values()];
    return {
        recentIds: page.sessions.map(item => item.id),
        nextCursor: page.nextCursor ? JSON.stringify(page.nextCursor) : null,
        sessions: sessions.map(agentSession),
        works: await listAgentWorks(db, owner, sessions, locale),
    };
}

export async function getWorkSession(db: DBService, owner: WorkOwner, locale: Locale, sessionId: string) {
    const session = await db.chat.readSession({ ...owner, sessionId });
    const sessions = session?.type === 'global' && !session.archivedAt ? [session] : [];
    return { sessions: sessions.map(agentSession), works: await listAgentWorks(db, owner, sessions, locale) };
}

export async function searchWorkSummaries(db: DBService, owner: WorkOwner, locale: Locale, term: string) {
    // All project members are already searchable locally. Only unfiled conversations can be missing.
    const sessions = await db.chat.listSessions({ ...owner, type: 'global', projectId: null });
    const matches = searchWorks(await listAgentWorks(db, owner, sessions, locale), term);
    return { works: matches.map(match => match.work) };
}

export async function listAgentWorks(db: DBService, owner: WorkOwner, sessions: ChatSessionRecord[], locale: Locale = routing.defaultLocale): Promise<AgentWorkSummary[]> {
    const sources = await db.chat.listWorkSources(
        owner,
        sessions.map(session => session.id),
    );
    return sessions
        .map(session => {
            const messages = sources.messages.filter(message => message.chatId === session.id);
            const runIds = new Set(messages.map(message => message.runId));
            const runs = sources.runs.filter(run => run.externalSessionId === `chat:${session.id}` || run.metadata?.chatId === session.id || runIds.has(run.id));
            runs.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
            const outputs = new Map<string, AgentWorkOutput>();
            const times = [session.updatedAt, session.lastMessageAt ?? session.createdAt, ...runs.map(run => run.updatedAt)];
            for (const report of sources.reports.filter(report => report.chatId === session.id)) {
                times.push(report.updatedAt);
                outputs.set(report.id, {
                    id: report.id,
                    title: report.title,
                    type: 'report',
                    available: report.status === 'ready',
                    origin: { kind: 'report', documentId: report.id },
                });
                for (const visual of report.visuals.filter(visual => visual.type === 'chart')) {
                    const id = `${report.id}:${visual.id}`;
                    outputs.set(id, {
                        id,
                        title: visual.title,
                        type: 'chart',
                        available: report.status === 'ready',
                        origin: { kind: 'report', documentId: report.id, visualId: visual.id },
                    });
                }
            }
            for (const artifact of sources.artifacts.filter(artifact => runs.some(run => run.id === artifact.workId || run.id === artifact.agentRunId))) {
                if (artifact.type === 'result_set' && artifact.resultStatus !== 'success') continue;
                times.push(artifact.updatedAt);
                const id = artifact.type === 'result_set' ? `result:${artifact.sourceResultSetId ?? artifact.resourceId}` : artifact.id;
                outputs.set(id, {
                    id,
                    title: artifact.title,
                    type: artifact.type === 'chart' ? 'chart' : 'result',
                    available:
                        artifact.status === 'ready' &&
                        artifact.resultStatus === 'success' &&
                        artifact.dataAvailability !== 'none' &&
                        (!artifact.expiresAt || artifact.expiresAt.getTime() > Date.now()) &&
                        (!artifact.resultExpiresAt || artifact.resultExpiresAt.getTime() > Date.now()),
                    origin: { kind: 'artifact', artifactId: artifact.id },
                });
            }
            for (const message of messages)
                for (const chart of message.charts) {
                    if (!chart.available) continue;
                    const id = `${message.id}:${chart.toolCallId}`;
                    outputs.set(id, {
                        id,
                        title: chart.title || translate(locale, 'WorkDocuments.Works.Types.chart'),
                        type: 'chart',
                        available: true,
                        origin: { kind: 'message', messageId: message.id, toolCallId: chart.toolCallId },
                    });
                }
            const items = [...outputs.values()];
            return {
                id: session.id,
                projectId: session.projectId ?? null,
                pinnedAt: session.pinnedAt?.toISOString() ?? null,
                title: displayWorkTitle(session),
                titlePending: ['pending', 'generating'].includes(String(session.metadata?.workTitleSource)),
                ...workActivity(runs[0]?.status, runs[0]?.metadata ?? null),
                updatedAt: new Date(Math.max(...times.map(time => time.getTime()))).toISOString(),
                counts: workCounts(items),
                outputs: items,
            };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
