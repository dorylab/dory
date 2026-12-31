import { ConnectionDialect } from '@dory/shared';
import { Locale } from '@dory/i18n/routing';

import type { NextRequest } from 'next/server';
import type { ContextDocument } from '@/lib/server/knowledge-memory/context';
import type { WorkbenchEvidence } from '@/lib/server/workbench-knowledge';
import type { KnowledgeCitation } from '@dory/shared/types/knowledge-citation';

export type ActionIntent = 'fix-sql-error' | 'optimize-performance' | 'rewrite-sql' | 'to-aggregation';

export type ActionContext = {
    organizationId?: string;
    userId?: string;
    connectionId?: string;
    dialect: ConnectionDialect;
    sql: string;
    req?: NextRequest;
    knowledge?: WorkbenchEvidence[];
    memory?: ContextDocument[];
    instruction?: string;
    database?: string;
    activeSchema?: string;
    candidateTables?: Array<{
        database?: string | null;
        schema?: string | null;
        name: string;
    }>;
    schemaContext?: string;
    locale?: Locale;
    model?: string | null;
    error?: {
        message: string;
        code?: string | number;
    };
};

export type ClarificationReply = { answer: string; choices?: string[] };

export type ActionResult = {
    sqlDraftProof?: string;
    title: string;
    explanation: string;
    fixedSql: string;
    failed?: boolean;
    needsClarification?: boolean;
    choices?: string[];
    knowledgeCitations?: KnowledgeCitation[];
    risk: 'low' | 'medium' | 'high';
};
