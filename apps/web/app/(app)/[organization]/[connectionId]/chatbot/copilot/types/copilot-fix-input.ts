import { ConnectionDialect } from '@dory/shared';
import type { CopilotEnvelopeMeta } from './copilot-envelope';

export type CopilotFixInput = {
    surface: 'sql';
    instruction?: string;
    meta?: CopilotEnvelopeMeta;
    model?: string | null;
    activeSchema?: string | null;
    candidateTables?: Array<{
        database?: string | null;
        schema?: string | null;
        name: string;
    }> | null;
    schemaContext?: string | null;

    lastExecution: {
        occurredAt?: number;
        dialect?: ConnectionDialect;
        database?: string | null;

        sql: string;
        error?: {
            message: string;
            code?: string | number | null;
        } | null;
    };
};
