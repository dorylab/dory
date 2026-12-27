import type { ChartOverride, ChatChartUpdate } from './chat-chart';

// -----------------------------
// Session
// -----------------------------

export type ChatSessionType = 'copilot' | 'global' | 'task';

export type WorkReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ChatSessionSettings {
    workReasoningEffort?: WorkReasoningEffort | null;
    workModelConfigId?: string | null;
    workModelId?: string | null;
    model?: string; // e.g. "gpt-5.2"
    temperature?: number;
    top_p?: number;
    maxOutputTokens?: number;
    systemPrompt?: string;
    toolsEnabled?: boolean;
    [k: string]: unknown;
}

export interface ChatSessionRecord {
    id: string;

    organizationId: string;
    userId: string;

    type: ChatSessionType;
    projectId?: string | null;

    // copilot 必填；global 必须为空（由 DB check 保证）
    tabId: string | null;

    connectionId: string | null;
    activeDatabase: string | null;
    activeSchema: string | null;

    title: string | null;
    settings: ChatSessionSettings | null;
    metadata: Record<string, unknown> | null;

    createdAt: Date;
    updatedAt: Date;
    archivedAt: Date | null;
    pinnedAt?: Date | null;
    lastMessageAt: Date | null;
}

export interface ChatSessionCreateGlobal {
    id?: string;
    organizationId: string;
    userId: string;

    type?: 'global';
    projectId?: string | null;
    connectionId?: string | null;
    activeDatabase?: string | null;
    activeSchema?: string | null;

    title?: string | null;
    settings?: ChatSessionSettings | null;
    metadata?: Record<string, unknown> | null;
}

export interface ChatSessionCreateOrGetCopilot {
    organizationId: string;
    userId: string;
    tabId: string;

    connectionId?: string | null;
    activeDatabase?: string | null;
    activeSchema?: string | null;

    title?: string | null;
    settings?: ChatSessionSettings | null;
    metadata?: Record<string, unknown> | null;
}

export interface ChatSessionUpdate {
    title?: string | null;
    metadata?: Record<string, unknown> | null;
    settings?: ChatSessionSettings | null;

    connectionId?: string | null;
    activeDatabase?: string | null;
    activeSchema?: string | null;

    archivedAt?: Date | null;
}

export interface ChatSessionPatchById {
    id: string;
    organizationId: string;
    userId: string;

    title?: string | null;
    metadata?: Record<string, unknown> | null;
    settings?: ChatSessionSettings | null;

    connectionId?: string | null;
    activeDatabase?: string | null;
    activeSchema?: string | null;

    archivedAt?: Date | null;
    lastMessageAt?: Date | null;
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ChatMessagePart =
    | {
          type: `tool-${string}`;
          toolCallId: string;
          state: 'input-streaming' | 'input-available' | 'output-available' | 'output-error' | 'output-denied';
          input?: unknown;
          output?: unknown;
          errorText?: string;
      }
    | { type: 'file'; filename?: string; mediaType: string; url: string; byteSize?: number }
    | { type: 'text'; text: string }
    | { type: 'code'; lang?: string; text: string }
    | {
          type: 'action';
          name: 'apply_sql';
          payload: {
              mode: 'replace_selection' | 'replace_all' | 'insert_at_cursor';
              sql: string;
          };
      }
    | {
          type: 'tool_call';
          tool: string;
          callId: string;
          args: Record<string, unknown>;
      }
    | {
          type: 'tool_result';
          callId: string;
          ok: boolean;
          result?: unknown;
          error?: string;
      };

export interface ChatMessageMetadata {
    model?: string;
    latencyMs?: number;
    tokenUsage?: { input?: number; output?: number; total?: number };
    requestId?: string;
    error?: { message: string; code?: string };
    [k: string]: unknown;
}

export interface ChatMessageRecord {
    id: string;

    organizationId: string;
    sessionId: string;

    userId: string | null;
    connectionId: string | null;

    role: ChatRole;

    parts: ChatMessagePart[];
    metadata: ChatMessageMetadata | null;

    createdAt: Date;

    sequence: string;
}

export interface ChatMessageInsert {
    id?: string;

    organizationId: string;
    sessionId: string;

    userId?: string | null;
    connectionId?: string | null;

    role: ChatRole;

    parts: ChatMessagePart[];
    metadata?: ChatMessageMetadata | null;

    createdAt?: Date;
}

export interface ChatRepository {
    readChartMessage(params: { organizationId: string; userId: string; sessionId: string; messageId: string }): Promise<ChatMessageRecord | null>;
    updateChartPresentation(params: ChatChartUpdate & { organizationId: string; userId: string }): Promise<ChartOverride>;
    init(): Promise<void>;

    createOrGetCopilotSession(input: ChatSessionCreateOrGetCopilot): Promise<ChatSessionRecord>;
    findCopilotSessionByTab(params: { organizationId: string; userId: string; tabId: string }): Promise<ChatSessionRecord | null>;

    createGlobalSession(input: ChatSessionCreateGlobal): Promise<ChatSessionRecord>;

    listSessions(params: {
        organizationId: string;
        userId: string;
        connectionId?: string;
        projectId?: string | null;
        includeArchived?: boolean;
        type?: ChatSessionType;
    }): Promise<ChatSessionRecord[]>;

    readSession(params: { organizationId: string; sessionId: string; userId: string }): Promise<ChatSessionRecord | null>;

    updateSession(params: {
        organizationId: string;
        sessionId: string;
        userId: string;
        patch: ChatSessionUpdate;
        expectedProjectId?: string | null;
        expectedProjectRevision?: number;
    }): Promise<ChatSessionRecord>;

    setWorkModelConfig(params: {
        organizationId: string;
        userId: string;
        sessionId: string;
        configId: string | null;
        modelId?: string | null;
        effort?: WorkReasoningEffort;
    }): Promise<void>;

    setWorkPinned(params: { organizationId: string; userId: string; sessionId: string; pinned: boolean }): Promise<void>;

    setWorkPinned(params: { organizationId: string; userId: string; sessionId: string; pinned: boolean }): Promise<void>;

    searchHistory(input: { organizationId: string; userId: string; term: string; projectId?: string; allowedSources: string[] | null; includeSql: boolean }): Promise<import('./work-turn').WorkHistoryMatch[]>;

    archiveSession(params: { organizationId: string; sessionId: string; userId: string }): Promise<void>;

    appendMessage(params: {
        organizationId: string;
        sessionId: string;
        userId: string;
        message: ChatMessageInsert;
        updateExistingAssistant?: boolean;
        sqlHandoffId?: string;
        sqlHandoffContext?: Record<string, unknown>;
        finishSqlHandoff?: { id: string; messageId: string; skip: boolean };
    }): Promise<ChatMessageRecord>;

    listMessages(params: { organizationId: string; sessionId: string; userId: string; limit?: number }): Promise<ChatMessageRecord[]>;
}
