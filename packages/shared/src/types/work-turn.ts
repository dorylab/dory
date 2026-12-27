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
