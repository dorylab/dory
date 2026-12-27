import type { PostgresDBClient } from '@dory/shared';
import type { WorkHistoryMatch } from '@dory/shared/types/work-turn';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { chatSessions as sessions, chatMessages as messages, works, workQuerySessions as queries, connections } from '../../schemas';
import { historyOwner } from '../organization/history-access';

type Search = { organizationId: string; userId: string; term: string; projectId?: string; allowedSources: string[] | null; includeSql: boolean };
function snippet(value: string, term: string) {
    const at = Math.max(0, value.toLocaleLowerCase().indexOf(term.toLocaleLowerCase()) - 45);
    return (at ? '…' : '') + value.slice(at, at + 155).replace(/\s+/g, ' ') + (value.length > at + 155 ? '…' : '');
}

/** Search only public turn text and the saved query ledger. Never scan hidden tool arguments, reasoning or reference previews. */
export async function searchWorkHistory(db: PostgresDBClient, input: Search): Promise<WorkHistoryMatch[]> {
    const { organizationId, userId, term, allowedSources, includeSql } = input;
    // Global Work often has no connectionId. A snippet can still contain data from every source in its history.
    const allowedHistory =
        allowedSources === null
            ? undefined
            : sql`ARRAY[${sql.join(
                  allowedSources.map(id => sql`${id}`),
                  sql`,`,
              )}]::text[]`;
    const owned = and(
        eq(sessions.organizationId, organizationId),
        historyOwner(sessions, userId),
        eq(sessions.type, 'global'),
        isNull(sessions.archivedAt),
        input.projectId === undefined ? undefined : eq(sessions.projectId, input.projectId),
        allowedHistory && sql`${sessions.sourceHistory} <@ ${allowedHistory}`,
        allowedSources === null ? undefined : or(isNull(sessions.connectionId), inArray(sessions.connectionId, allowedSources)),
    );
    const body = sql<string>`(select string_agg(part->>'text', ' ' order by idx) from jsonb_array_elements(case when jsonb_typeof(${messages.parts})='array' then ${messages.parts} else '[]'::jsonb end) with ordinality as item(part,idx) where part->>'type'='text')`;
    const rows = await db
        .select({ messageId: messages.id, sessionId: sessions.id, title: sessions.title, body })
        .from(sessions)
        .innerJoin(messages, and(eq(sessions.id, messages.sessionId), eq(messages.organizationId, organizationId)))
        .where(and(owned, inArray(messages.role, ['user', 'assistant']), sql`strpos(lower(${body}),lower(${term}))>0`))
        .orderBy(desc(messages.createdAt))
        .limit(24);
    const matches: WorkHistoryMatch[] = rows.map(({ body, ...row }) => ({ ...row, kind: 'message', snippet: snippet(body, term) }));
    if (!includeSql) return matches;
    const source = sql<string>`concat_ws(' · ',${connections.name},${queries.database})`;
    const executed = await db
        .select({ sessionId: sessions.id, title: sessions.title, workId: queries.workId, querySession: queries.sessionId, sqlText: queries.sqlText, source })
        .from(sessions)
        .innerJoin(
            works,
            and(
                eq(works.organizationId, organizationId),
                historyOwner(works, userId),
                allowedHistory && sql`${works.sourceHistory} <@ ${allowedHistory}`,
                isNull(works.archivedAt),
                or(sql`${works.externalSessionId}=concat('chat:',${sessions.id})`, sql`${works.metadata}->>'chatId'=${sessions.id}`),
            ),
        )
        .innerJoin(queries, and(eq(queries.workId, works.workId), eq(queries.userId, userId)))
        .leftJoin(connections, and(eq(connections.id, queries.connectionId), eq(connections.organizationId, organizationId)))
        .where(
            and(
                owned,
                allowedSources === null ? undefined : inArray(queries.connectionId, allowedSources),
                or(sql`strpos(lower(${queries.sqlText}),lower(${term}))>0`, sql`strpos(lower(${source}),lower(${term}))>0`),
            ),
        )
        .orderBy(desc(queries.startedAt))
        .limit(24);
    return [
        ...executed.map(({ sqlText, source, ...row }): WorkHistoryMatch => {
            const byName = source.toLocaleLowerCase().includes(term.toLocaleLowerCase());
            return { ...row, kind: byName ? 'source' : 'sql', snippet: snippet(byName ? source : sqlText, term) };
        }),
        ...matches,
    ];
}
