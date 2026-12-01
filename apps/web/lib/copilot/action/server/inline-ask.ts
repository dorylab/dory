import 'server-only';

import type { ConnectionDialect } from '@dory/shared';
import type { Locale } from '@dory/i18n/routing';
import { hydrateActionContext } from './hydrate-action-context';
import { executeGenerateSql } from './quick-actions/generate-sql/executor';
import type { ActionContext } from '../types';

type InlineAskTableRef = {
    database?: string | null;
    schema?: string | null;
    name: string;
};

export type InlineAskInput = {
    prompt: string;
    editorSql: string;
    connectionId: string;
    dialect: ConnectionDialect;
    database?: string | null;
    activeSchema?: string | null;
    candidateTables?: InlineAskTableRef[] | null;
    schemaContext?: string | null;
    model?: string | null;
};

type InlineAskIdentity = {
    organizationId: string;
    userId: string;
    locale?: Locale;
    req?: ActionContext['req'];
};

function toInlineAskActionContext(input: InlineAskInput, options: InlineAskIdentity): ActionContext {
    return {
        organizationId: options.organizationId,
        userId: options.userId,
        connectionId: input.connectionId,
        dialect: input.dialect,
        sql: input.editorSql,
        instruction: input.prompt,
        req: options.req,
        database: input.database ?? undefined,
        activeSchema: input.activeSchema ?? undefined,
        candidateTables: input.candidateTables ?? undefined,
        schemaContext: input.schemaContext ?? undefined,
        locale: options.locale,
        model: input.model ?? null,
    };
}

export async function runInlineAskSqlGeneration(input: InlineAskInput, options: InlineAskIdentity) {
    const ctx = await hydrateActionContext(toInlineAskActionContext(input, options));
    return executeGenerateSql(ctx);
}
