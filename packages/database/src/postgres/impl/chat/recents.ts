import type { ChatSessionRecord, PostgresDBClient } from '@dory/shared';
import { desc, eq, sql } from 'drizzle-orm';

import { artifacts, chatMessages, chatSessions, resultSets, workDocuments, works } from '../../schemas';
import { historyOwner } from '../organization/history-access';

type Cursor = { updatedAt: string; id: string };

/**
 * Match listAgentWorks' activity clock before paging. Only the selected page needs
 * complete session rows, chart extraction and approval/read projections.
 */
export async function readRecentWorkSessions(db: PostgresDBClient, owner: { organizationId: string; userId: string }, limit: number, before?: Cursor) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid recent work page size');
    const { organizationId, userId } = owner;
    const page = sql`(
        with visible as (
            select ${chatSessions.id} as id,
                greatest(${chatSessions.updatedAt}, coalesce(${chatSessions.lastMessageAt}, ${chatSessions.createdAt})) as activity_at
            from ${chatSessions}
            where ${chatSessions.organizationId} = ${organizationId} and ${historyOwner(chatSessions, userId)}
                and ${chatSessions.type} = 'global' and ${chatSessions.archivedAt} is null
        ), runs as (
            select ${works.workId} as run_id, ${works.updatedAt} as run_at,
                ${works.metadata}->>'chatId' as chat_id,
                case when ${works.externalSessionId} like 'chat:%' then substr(${works.externalSessionId}, 6) end as external_chat_id
            from ${works}
            where ${works.organizationId} = ${organizationId} and ${historyOwner(works, userId)} and ${works.archivedAt} is null
        ), linked_runs as (
            select visible.id, runs.run_id, runs.run_at
            from runs
            cross join lateral (values (runs.chat_id), (runs.external_chat_id)) as link(session_id)
            join visible on visible.id = link.session_id
            union
            select visible.id, runs.run_id, runs.run_at
            from ${chatMessages}
            join visible on visible.id = ${chatMessages.sessionId}
            join runs on runs.run_id = ${chatMessages.metadata}->>'agentRunId'
            where ${chatMessages.organizationId} = ${organizationId} and ${chatMessages.role} = 'assistant'
        ), activity as (
            select id, activity_at from visible
            union all
            select id, run_at from linked_runs
            union all
            select visible.id, ${workDocuments.updatedAt}
            from ${workDocuments}
            join visible on visible.id = ${workDocuments.chatId}
            where ${workDocuments.organizationId} = ${organizationId} and ${historyOwner(workDocuments, userId)} and ${workDocuments.archivedAt} is null
            union all
            select linked_runs.id, ${artifacts.updatedAt}
            from ${artifacts}
            cross join lateral (values (${artifacts.workId}), (${artifacts.agentRunId})) as link(run_id)
            join linked_runs on linked_runs.run_id = link.run_id
            left join ${resultSets} on ${resultSets.id} = ${artifacts.sourceResultSetId} and ${resultSets.organizationId} = ${organizationId}
            where ${artifacts.organizationId} = ${organizationId}
                and (${artifacts.type} = 'chart' or (${artifacts.type} = 'result_set' and ${resultSets.status} = 'success'))
        ), ranked as (
            select id, date_trunc('milliseconds', max(activity_at)) as activity_at from activity group by id
        )
        select id, activity_at from ranked
        ${before ? sql`where (activity_at, id) < (${before.updatedAt}::timestamptz, ${before.id})` : sql``}
        order by activity_at desc, id desc
        limit ${limit + 1}
    ) recent`;

    const activityAt = sql<Date>`recent.activity_at`.mapWith(chatSessions.updatedAt);
    const rows = await db
        .select({ session: chatSessions, activityAt })
        .from(chatSessions)
        .innerJoin(page, eq(chatSessions.id, sql`recent.id`))
        .orderBy(desc(activityAt), desc(chatSessions.id));
    const last = rows[limit - 1];
    return {
        sessions: rows.slice(0, limit).map(row => row.session as ChatSessionRecord),
        nextCursor: rows.length > limit ? { updatedAt: last.activityAt.toISOString(), id: last.session.id } : null,
    };
}
