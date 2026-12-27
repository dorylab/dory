import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import { WorkTurnRepository } from './work-turns';
import { WorkWriteRepository } from './work-writes';
import { WorkActionRepository } from './work-actions';
import { isDeepStrictEqual } from 'node:util';
import { bindSqlHandoff, releaseSqlHandoff } from '../knowledge/handoffs';
import { historyOwner } from '../organization/history-access';
import { translateDatabase } from '@dory/database/i18n';
import { getClient } from '@dory/database/postgres/client';
import { chatMessages, chatSessions, workProjects } from '@dory/database/postgres/schemas';
import type {
    ChatMessageInsert,
    ChatMessageRecord,
    ChatRepository,
    ChatSessionCreateGlobal,
    ChatSessionCreateOrGetCopilot,
    ChatSessionRecord,
    ChatSessionType,
    PostgresDBClient,
} from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import type { ChartOverride, ChatChartUpdate } from '@dory/shared/types/chat-chart';
import { getChartOverride, readStoredChart, validateChartPresentation } from '@dory/shared/utils/chat-chart';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { lockWorkProject } from '../work-projects';
import { readRecentWorkSessions } from './recents';
import { searchWorkHistory } from './search';
import { readWorkSources } from './work-sources';

type DBLike = PostgresDBClient;

export class PostgresChatRepository implements ChatRepository {
    private db!: PostgresDBClient;

    get turns() {
        return new WorkTurnRepository(this.db);
    }

    searchHistory(input: Parameters<typeof searchWorkHistory>[1]) {
        return searchWorkHistory(this.db, input);
    }
    get writes() {
        return new WorkWriteRepository(this.db);
    }

    get actions() {
        return new WorkActionRepository(this.db);
    }

    private deriveTitleFromParts(parts: ChatMessageInsert['parts']) {
        if (!Array.isArray(parts)) return null;
        const textPart = parts.find(part => part?.type === 'text' && typeof (part as any).text === 'string');
        const codePart = parts.find(part => part?.type === 'code' && typeof (part as any).text === 'string');
        const raw = (textPart as any)?.text ?? (codePart as any)?.text ?? '';
        const normalized = raw.replace(/\s+/g, ' ').trim();
        if (!normalized) return null;
        return normalized.length > 60 ? `${normalized.slice(0, 60)}...` : normalized;
    }

    async init(client?: PostgresDBClient): Promise<void> {
        try {
            this.db = client ?? (await getClient());
        } catch (error) {
            console.error(translateDatabase('Database.Logs.ChatRepoInitFailed'), error);
            throw new DatabaseError(translateDatabase('Database.Errors.InitFailed'), 500);
        }
    }

    private assertInited() {
        if (!this.db) throw new DatabaseError(translateDatabase('Database.Errors.NotInitialized'), 500);
    }

    private async getScopedSessionOn(
        db: DBLike,
        params: {
            organizationId: string;
            sessionId: string;
            userId: string;
            allowArchived?: boolean;
        },
    ) {
        const [session] = await db
            .select({
                id: chatSessions.id,
                organizationId: chatSessions.organizationId,
                userId: chatSessions.userId,
                archivedAt: chatSessions.archivedAt,
                type: chatSessions.type,
                title: chatSessions.title,
                metadata: chatSessions.metadata,
            })
            .from(chatSessions)
            .where(and(eq(chatSessions.id, params.sessionId), eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)));

        if (!session) throw new DatabaseError(translateDatabase('Database.Errors.ChatSessionNotFound'), 404);
        if (!params.allowArchived && session.archivedAt) {
            throw new DatabaseError(translateDatabase('Database.Errors.ChatSessionArchived'), 409);
        }

        return session;
    }

    /**
     * ✅ createOrGet Copilot Session (concurrency-safe)
     */
    async createOrGetCopilotSession(input: ChatSessionCreateOrGetCopilot): Promise<ChatSessionRecord> {
        this.assertInited();

        const now = new Date();
        const id = newEntityId();

        const result = await this.db.execute(sql`
      INSERT INTO chat_sessions (
        id, organization_id, user_id, type, tab_id,
        connection_id, active_database, active_schema,
        title, settings, metadata,
        created_at, updated_at, archived_at, last_message_at
      ) VALUES (
        ${id}, ${input.organizationId}, ${input.userId}, 'copilot', ${input.tabId},
        ${input.connectionId ?? null}, ${input.activeDatabase ?? null}, ${input.activeSchema ?? null},
        ${input.title ?? null}, ${input.settings ?? null}, ${input.metadata ?? null},
        ${now}, ${now}, NULL, NULL
      )
      ON CONFLICT (organization_id, user_id, tab_id) WHERE type = 'copilot'
      DO UPDATE SET
        connection_id = COALESCE(EXCLUDED.connection_id, chat_sessions.connection_id),
        active_database = COALESCE(EXCLUDED.active_database, chat_sessions.active_database),
        active_schema = COALESCE(EXCLUDED.active_schema, chat_sessions.active_schema),
        title = COALESCE(EXCLUDED.title, chat_sessions.title),
        settings = COALESCE(EXCLUDED.settings, chat_sessions.settings),
        metadata = COALESCE(EXCLUDED.metadata, chat_sessions.metadata),
        updated_at = ${now},
        archived_at = NULL
      RETURNING *;
    `);

        const row = (result as any)?.rows?.[0] ?? (result as any)?.[0];
        if (!row) throw new DatabaseError(translateDatabase('Database.Errors.ChatCopilotSessionFailed'), 500);
        return row as ChatSessionRecord;
    }

    async findCopilotSessionByTab(params: { organizationId: string; userId: string; tabId: string }): Promise<ChatSessionRecord | null> {
        this.assertInited();

        const [record] = await this.db
            .select()
            .from(chatSessions)
            .where(
                and(
                    eq(chatSessions.organizationId, params.organizationId),
                    historyOwner(chatSessions, params.userId),
                    eq(chatSessions.tabId, params.tabId),
                    eq(chatSessions.type, 'copilot'),
                ),
            );

        return (record as ChatSessionRecord | undefined) ?? null;
    }

    /**
     * ✅ create Global Session (multiple allowed)
     */
    async createGlobalSession(input: ChatSessionCreateGlobal): Promise<ChatSessionRecord> {
        this.assertInited();
        const projectId = input.projectId;
        if (projectId == null) return this.insertGlobalSession(this.db, input);
        return this.db.transaction(async tx => {
            const project = await lockWorkProject(tx, { ...input, projectId });
            const revision = input.metadata?.projectRevision;
            if (revision !== undefined && project.revision !== revision) throw new DatabaseError('Project settings changed. Reload and try again.', 409);
            return this.insertGlobalSession(tx, input);
        });
    }

    private async insertGlobalSession(db: Pick<PostgresDBClient, 'insert'>, input: ChatSessionCreateGlobal): Promise<ChatSessionRecord> {
        const now = new Date();
        const id = input.id ?? newEntityId();

        const result = await db
            .insert(chatSessions)
            .values({
                id,
                organizationId: input.organizationId,
                userId: input.userId,
                type: 'global',
                projectId: input.projectId ?? null,
                tabId: null,
                connectionId: input.connectionId ?? null,
                activeDatabase: input.activeDatabase ?? null,
                activeSchema: input.activeSchema ?? null,
                title: input.title ?? null,
                settings: input.settings ?? null,
                metadata: input.metadata ?? null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                lastMessageAt: null,
            })
            .onConflictDoNothing({ target: chatSessions.id })
            .returning();

        const row = result?.[0];
        if (!row) throw new DatabaseError('WORK_TURN_BUSY', 409);
        return row as ChatSessionRecord;
    }

    async listSessions(params: {
        organizationId: string;
        userId: string;
        connectionId?: string;
        projectId?: string | null;
        includeArchived?: boolean;
        type?: ChatSessionType;
        sidebarOnly?: boolean;
    }) {
        this.assertInited();

        const conds = [eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)];
        if (params.connectionId) conds.push(eq(chatSessions.connectionId, params.connectionId));
        if (params.projectId !== undefined) conds.push(params.projectId === null ? isNull(chatSessions.projectId) : eq(chatSessions.projectId, params.projectId));
        if (!params.includeArchived) conds.push(isNull(chatSessions.archivedAt));
        if (params.type) conds.push(eq(chatSessions.type, params.type));
        const sidebar = params.sidebarOnly ? or(isNotNull(chatSessions.projectId), isNotNull(chatSessions.pinnedAt)) : undefined;

        const rows = await this.db
            .select()
            .from(chatSessions)
            .where(and(...conds, sidebar))
            .orderBy(desc(chatSessions.lastMessageAt), desc(chatSessions.updatedAt));

        return rows as ChatSessionRecord[];
    }

    async listRecentWorkSessions(owner: { organizationId: string; userId: string }, limit: number, before?: { updatedAt: string; id: string }) {
        this.assertInited();
        return readRecentWorkSessions(this.db, owner, limit, before);
    }

    async readSession(params: { organizationId: string; sessionId: string; userId: string }) {
        this.assertInited();
        const [record] = await this.db
            .select()
            .from(chatSessions)
            .where(and(eq(chatSessions.id, params.sessionId), eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)));

        return (record as ChatSessionRecord | undefined) ?? null;
    }

    async setWorkPinned(params: Parameters<ChatRepository['setWorkPinned']>[0]): Promise<void> {
        this.assertInited();
        const [row] = await this.db
            .update(chatSessions)
            .set({
                pinnedAt: params.pinned ? sql`coalesce(${chatSessions.pinnedAt}, now())` : null,
                // Override the automatic update timestamp so pins do not change Work recency.
                updatedAt: chatSessions.updatedAt,
            })
            .where(
                and(
                    eq(chatSessions.organizationId, params.organizationId),
                    historyOwner(chatSessions, params.userId),
                    eq(chatSessions.id, params.sessionId),
                    eq(chatSessions.type, 'global'),
                    isNull(chatSessions.archivedAt),
                ),
            )
            .returning({ id: chatSessions.id });
        if (!row) throw new DatabaseError(translateDatabase('Database.Errors.ChatSessionNotFound'), 404);
    }

    async setWorkModelConfig(params: {
        organizationId: string;
        userId: string;
        sessionId: string;
        configId: string | null;
        modelId?: string | null;
        effort?: WorkReasoningEffort;
    }) {
        this.assertInited();
        const { organizationId, userId, sessionId, configId } = params;
        const [row] = await this.db
            .update(chatSessions)
            .set({
                settings: sql`(coalesce(${chatSessions.settings}, '{}'::jsonb) - 'workModelId' - 'workReasoningEffort') || ${JSON.stringify({ workModelConfigId: configId, workModelId: params.modelId ?? undefined, workReasoningEffort: params.effort })}::jsonb`,
            })
            .where(
                and(
                    eq(chatSessions.organizationId, organizationId),
                    historyOwner(chatSessions, userId),
                    eq(chatSessions.id, sessionId),
                    eq(chatSessions.type, 'global'),
                    isNull(chatSessions.archivedAt),
                ),
            )
            .returning({ id: chatSessions.id });
        if (!row) throw new DatabaseError(translateDatabase('Database.Errors.ChatSessionNotFound'), 404);
    }

    async listWorkSources(owner: { organizationId: string; userId: string }, selection: string[] | { projectId: string }) {
        this.assertInited();
        return readWorkSources(this.db, owner, selection);
    }

    async claimWorkTitle(owner: { organizationId: string; userId: string; sessionId: string }) {
        this.assertInited();
        const [row] = await this.db
            .update(chatSessions)
            .set({
                metadata: sql`coalesce(${chatSessions.metadata}, '{}'::jsonb) || '{"workTitleSource":"generating"}'::jsonb`,
            })
            .where(
                and(
                    eq(chatSessions.id, owner.sessionId),
                    eq(chatSessions.organizationId, owner.organizationId),
                    historyOwner(chatSessions, owner.userId),
                    isNull(chatSessions.archivedAt),
                    isNull(chatSessions.title),
                    sql`${chatSessions.metadata}->>'workTitleSource' in ('pending', 'failed')`,
                ),
            )
            .returning({ id: chatSessions.id });
        return Boolean(row);
    }

    async finishWorkTitle(owner: { organizationId: string; userId: string; sessionId: string }, title: string | null) {
        this.assertInited();
        await this.db
            .update(chatSessions)
            .set({
                title,
                updatedAt: new Date(),
                metadata: sql`coalesce(${chatSessions.metadata}, '{}'::jsonb) || ${JSON.stringify({ workTitleSource: title ? 'agent' : 'failed' })}::jsonb`,
            })
            .where(
                and(
                    eq(chatSessions.id, owner.sessionId),
                    eq(chatSessions.organizationId, owner.organizationId),
                    historyOwner(chatSessions, owner.userId),
                    isNull(chatSessions.archivedAt),
                    sql`${chatSessions.metadata}->>'workTitleSource' = 'generating'`,
                ),
            );
    }

    async updateSession(params: Parameters<ChatRepository['updateSession']>[0]) {
        this.assertInited();
        await this.getScopedSessionOn(this.db, params);

        const data = params.patch;
        const updatePayload: Record<string, any> = {};
        let hasChanges = false;

        const assign = (key: string, value: any) => {
            updatePayload[key] = value ?? null;
            hasChanges = true;
        };

        if (data.title !== undefined) assign('title', data.title);
        if (data.metadata !== undefined) {
            const metadata = data.metadata === null ? null : JSON.stringify(data.metadata);
            // Preserve the title claim atomically while retaining metadata replacement semantics.
            assign(
                'metadata',
                sql`case when ${chatSessions.metadata} ? 'workTitleSource'
                then coalesce(${metadata}::jsonb, '{}'::jsonb) || jsonb_build_object('workTitleSource', ${chatSessions.metadata}->'workTitleSource')
                else ${metadata}::jsonb end`,
            );
        }
        if (data.title !== undefined) {
            const metadata = data.metadata === undefined ? sql`coalesce(${chatSessions.metadata}, '{}'::jsonb)` : sql`${JSON.stringify(data.metadata ?? {})}::jsonb`;
            assign('metadata', sql`${metadata} || '{"workTitleSource":"user"}'::jsonb`);
        }
        if ((data as any).settings !== undefined) assign('settings', (data as any).settings);
        if ((data as any).connectionId !== undefined) assign('connectionId', (data as any).connectionId);
        if ((data as any).activeDatabase !== undefined) assign('activeDatabase', (data as any).activeDatabase);
        if ((data as any).activeSchema !== undefined) assign('activeSchema', (data as any).activeSchema);
        if ((data as any).archivedAt !== undefined) assign('archivedAt', (data as any).archivedAt);

        if (hasChanges) {
            // A project may have been edited, deleted or assigned while the turn was being prepared.
            const { expectedProjectId, expectedProjectRevision } = params;
            const matchingRevision =
                expectedProjectRevision === undefined
                    ? null
                    : this.db
                          .select({ id: workProjects.id })
                          .from(workProjects)
                          .where(
                              and(
                                  eq(workProjects.organizationId, params.organizationId),
                                  eq(workProjects.userId, params.userId),
                                  eq(workProjects.revision, expectedProjectRevision),
                              ),
                          );
            const [saved] = await this.db
                .update(chatSessions)
                .set({ ...updatePayload, updatedAt: new Date() } as any)
                .where(
                    and(
                        eq(chatSessions.id, params.sessionId),
                        eq(chatSessions.organizationId, params.organizationId),
                        historyOwner(chatSessions, params.userId),
                        expectedProjectId === undefined ? undefined : expectedProjectId === null ? isNull(chatSessions.projectId) : eq(chatSessions.projectId, expectedProjectId),
                        matchingRevision ? inArray(chatSessions.projectId, matchingRevision) : undefined,
                    ),
                )
                .returning({ id: chatSessions.id });
            if (!saved && (expectedProjectId !== undefined || expectedProjectRevision !== undefined))
                throw new DatabaseError('Project or session changed. Reload and try again.', 409);
        }

        const [updated] = await this.db
            .select()
            .from(chatSessions)
            .where(and(eq(chatSessions.id, params.sessionId), eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)));

        if (!updated) throw new DatabaseError(translateDatabase('Database.Errors.ChatUpdateSessionNotFound'), 404);
        return updated as ChatSessionRecord;
    }

    async archiveSession(params: { organizationId: string; sessionId: string; userId: string }) {
        this.assertInited();
        await this.getScopedSessionOn(this.db, { ...params, allowArchived: true });

        await this.db
            .update(chatSessions)
            .set({ archivedAt: new Date(), updatedAt: new Date() } as any)
            .where(and(eq(chatSessions.id, params.sessionId), eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)));
    }

    async readChartMessage(params: { organizationId: string; userId: string; sessionId: string; messageId: string }) {
        this.assertInited();
        await this.getScopedSessionOn(this.db, { ...params, allowArchived: false });
        const [message] = await this.db
            .select()
            .from(chatMessages)
            .where(
                and(
                    eq(chatMessages.organizationId, params.organizationId),
                    eq(chatMessages.sessionId, params.sessionId),
                    eq(chatMessages.id, params.messageId),
                    eq(chatMessages.role, 'assistant'),
                ),
            );
        return message ? (message as ChatMessageRecord) : null;
    }

    async updateChartPresentation(params: ChatChartUpdate & { organizationId: string; userId: string }): Promise<ChartOverride> {
        this.assertInited();
        return this.db.transaction(async tx => {
            await this.getScopedSessionOn(tx as unknown as DBLike, { ...params, allowArchived: false });
            // Use the same lock order as message persistence.
            await tx.select({ id: chatSessions.id }).from(chatSessions).where(eq(chatSessions.id, params.sessionId)).for('update');
            const [message] = await tx
                .select()
                .from(chatMessages)
                .where(and(eq(chatMessages.id, params.messageId), eq(chatMessages.sessionId, params.sessionId), eq(chatMessages.organizationId, params.organizationId)))
                .for('update');
            if (!message || message.role !== 'assistant') throw new DatabaseError('Chart message not found', 404);
            if (message.metadata?.responseStatus && message.metadata.responseStatus !== 'completed')
                throw new DatabaseError('Wait for the response to complete before editing its charts', 409);
            const parts = Array.isArray(message.parts) ? (message.parts as Array<Record<string, unknown>>) : [];
            const part = parts.find(part => (part.toolCallId ?? part.callId) === params.toolCallId && readStoredChart(part));
            const chart = part && readStoredChart(part);
            if (!chart || !chart.data.length || (chart.dataState && chart.dataState !== 'ready')) throw new DatabaseError('Chart not found or unavailable', 404);
            const current = getChartOverride(message.metadata, params.toolCallId);
            if (current.version !== params.expectedVersion) throw new DatabaseError('This chart changed in another window. Reload before saving.', 409);
            const snapshot = params.snapshot ?? current.snapshot;
            if (params.presentation || snapshot) {
                const problem = validateChartPresentation({ ...chart, ...params.presentation, ...snapshot });
                if (problem) throw new DatabaseError(`Invalid chart presentation: ${problem}`, 400);
            }
            // Retain the revision on reset to prevent an old editor overwriting a newer edit.
            const entry: ChartOverride = { version: current.version + 1, presentation: params.presentation, ...(snapshot ? { snapshot } : {}) };
            const previous = message.metadata?.chartOverrides;
            const overrides = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
            await tx
                .update(chatMessages)
                .set({ metadata: { ...message.metadata, chartOverrides: { ...overrides, [params.toolCallId]: entry } } })
                .where(eq(chatMessages.id, params.messageId));
            await tx.update(chatSessions).set({ updatedAt: new Date() }).where(eq(chatSessions.id, params.sessionId));
            return entry;
        });
    }

    async appendMessage(params: {
        organizationId: string;
        sessionId: string;
        userId: string;
        message: ChatMessageInsert;
        updateExistingAssistant?: boolean;
        sqlHandoffId?: string;
        sqlHandoffContext?: Record<string, unknown>;
        finishSqlHandoff?: { id: string; messageId: string; skip: boolean };
    }): Promise<ChatMessageRecord> {
        this.assertInited();

        const now = new Date();
        const messageId = params.message.id ?? newEntityId();

        return await this.db.transaction(async tx => {
            const session = await this.getScopedSessionOn(tx as any, {
                organizationId: params.organizationId,
                sessionId: params.sessionId,
                userId: params.userId,
                allowArchived: false,
            });

            await tx.select({ id: chatSessions.id }).from(chatSessions).where(eq(chatSessions.id, params.sessionId)).for('update');
            const [existing] = await tx
                .select()
                .from(chatMessages)
                .where(and(eq(chatMessages.id, messageId), eq(chatMessages.sessionId, params.sessionId), eq(chatMessages.organizationId, params.organizationId)));
            const handoff = params.sqlHandoffId
                ? {
                      id: params.sqlHandoffId,
                      organizationId: params.organizationId,
                      userId: params.userId,
                      chatId: params.sessionId,
                      context: params.sqlHandoffContext,
                      messageId,
                  }
                : null;
            if (handoff && params.message.role !== 'user') throw new DatabaseError('A SQL handoff requires a user message.', 400);
            if (existing && handoff) {
                if (existing.role !== 'user' || existing.userId !== params.userId || !isDeepStrictEqual(existing.parts, JSON.parse(JSON.stringify(params.message.parts)))) {
                    throw new DatabaseError('The original handoff message changed.', 409);
                }
                await bindSqlHandoff(tx, { ...handoff, replay: true });
            }
            if (params.finishSqlHandoff) {
                if (
                    params.message.role !== 'assistant' ||
                    params.message.metadata?.userMessageId !== params.finishSqlHandoff.messageId ||
                    (existing && (existing.role !== 'assistant' || existing.metadata?.requestId !== params.message.metadata?.requestId))
                ) {
                    throw new DatabaseError('SQL handoff response does not match this turn.', 409);
                }
                await releaseSqlHandoff(tx, { ...params.finishSqlHandoff, organizationId: params.organizationId, userId: params.userId, chatId: params.sessionId });
            }
            if (existing) {
                if (
                    params.updateExistingAssistant &&
                    existing.role === 'assistant' &&
                    params.message.role === 'assistant' &&
                    existing.metadata?.requestId === params.message.metadata?.requestId
                ) {
                    const [updated] = await tx
                        .update(chatMessages)
                        .set({
                            parts: params.message.parts,
                            metadata: {
                                ...params.message.metadata,
                                ...(existing.metadata?.chartOverrides ? { chartOverrides: existing.metadata.chartOverrides } : {}),
                                summarySaved: existing.metadata?.summarySaved === true || params.message.metadata?.summarySaved === true,
                            },
                        })
                        .where(and(eq(chatMessages.id, messageId), eq(chatMessages.organizationId, params.organizationId)))
                        .returning();
                    return updated as ChatMessageRecord;
                }
                return existing as ChatMessageRecord;
            }

            const normalizedUserId = params.message.role === 'user' ? params.userId : (params.message.userId ?? null);

            const shouldAutoTitle = session.type === 'global' && !session.metadata?.workTitleSource && params.message.role === 'user' && (!session.title || !session.title.trim());
            const autoTitle = shouldAutoTitle ? this.deriveTitleFromParts(params.message.parts) : null;

            const [inserted] = await (tx as any)
                .insert(chatMessages)
                .values({
                    id: messageId,
                    organizationId: params.organizationId,
                    sessionId: params.sessionId,
                    userId: normalizedUserId,
                    connectionId: params.message.connectionId ?? null,
                    role: params.message.role,
                    parts: params.message.parts as any,
                    metadata: params.message.metadata ?? null,
                    createdAt: now,
                } as any)
                .returning();

            await (tx as any)
                .update(chatSessions)
                .set({
                    lastMessageAt: sql`GREATEST(COALESCE(${chatSessions.lastMessageAt}, ${now}), ${now})`,
                    updatedAt: now,
                    ...(autoTitle ? { title: autoTitle } : {}),
                } as any)
                .where(and(eq(chatSessions.id, params.sessionId), eq(chatSessions.organizationId, params.organizationId), historyOwner(chatSessions, params.userId)));

            if (!inserted) throw new DatabaseError(translateDatabase('Database.Errors.ChatInsertMessageFailed'), 500);
            if (handoff) await bindSqlHandoff(tx, { ...handoff, replay: false });
            return inserted as ChatMessageRecord;
        });
    }

    async listMessages(params: { organizationId: string; sessionId: string; userId: string; limit?: number }) {
        this.assertInited();
        await this.getScopedSessionOn(this.db, { ...params, allowArchived: true });

        let q = this.db
            .select()
            .from(chatMessages)
            .where(and(eq(chatMessages.organizationId, params.organizationId), eq(chatMessages.sessionId, params.sessionId)))
            .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));

        if (params.limit && params.limit > 0) q = (q as any).limit(params.limit);

        const rows = await q;
        const replies = rows.filter(row => row.role === 'assistant');
        const project = await this.actions.projectCompletions(params, replies);
        for (const row of replies) row.metadata = project(row.sessionId, row.metadata);
        return rows as ChatMessageRecord[];
    }
}
