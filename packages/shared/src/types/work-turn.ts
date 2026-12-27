export type WorkTurnStatus = 'running' | 'clarification' | 'approval' | 'completed' | 'partial' | 'failed' | 'stopped' | 'unknown';
export type WorkBranchSource = { sessionId: string; messageId: string };
export type WorkTurnView = {
    requestId: string;
    messageId: string;
    ordinal: number;
    status: WorkTurnStatus;
    responseId: string | null;
    steerable: boolean;
    steerId: string | null;
    steerApplied: boolean;
    approval: boolean;
    origin: WorkBranchSource | null;
};
export type WorkHistoryMatch = {
    sessionId: string;
    title: string | null;
    snippet: string;
    kind: 'message' | 'sql' | 'source';
    messageId?: string;
    workId?: string;
    querySession?: string;
};

export type WorkQueueDraft = { id: string; text: string };
export type WorkQueueSnapshot = { revision: number; drafts: WorkQueueDraft[] };
