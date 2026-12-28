import type { KnowledgeAccess } from '@/lib/server/knowledge-access';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import type { AnalysisScope } from '@dory/shared/types/work-document';

export type WorkWriteTurn = {
    database?: {
        importOnly?: boolean;
        description: string;
        execute: (input: unknown) => Promise<unknown>;
    };
    grant: { mode: 'ask' | 'full'; revision: string; req: NextRequest };
};

export type WebActionServices = {
    db: DBService;
    analysisScope?: AnalysisScope;
    agentPreflight?: boolean;
    approvedDatabaseRevision?: string;
    approvedStudioSource?: import('@dory/drivers/studio').StudioSource;
    workWrite?: (input: unknown) => Promise<unknown>;
    workGrant?: WorkWriteTurn['grant'];
    knowledgeAccess?: KnowledgeAccess;
    agentEventId?: string;
    agentToolCallId?: string;
    agentActivitySource?: 'automatic' | 'tool';
    agentTurn?: { workId: string; requestId: string; responseMessageId: string };
    req?: NextRequest;
    requestOrigin?: string | null;
    workspaceOrigin?: string | null;
    defer?: (task: () => Promise<void> | void) => void;
};
