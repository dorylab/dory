import 'server-only';

import { NextResponse } from 'next/server';

import { createUserActionContext } from '@/lib/actions/server/context.shared';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { isLocalMissingAiEnvError } from '@/lib/ai/execution/route-dispatch';
import { runInlineAskSqlGeneration, type InlineAskInput } from '@/lib/copilot/action/server/inline-ask';
import { translate } from '@dory/i18n/translate';
import { getServerLocale } from '@dory/i18n/server';
import { normalizeSqlDialect } from '@/lib/sql/sql-dialect';
import type { ConnectionType } from '@dory/shared/types/connections';

export const runtime = 'nodejs';

type InlineAskRequestBody = {
    tabId?: string;
    prompt?: string | null;
    clarification?: InlineAskInput['clarification'];
    editorSql?: string | null;
    connectionId?: string | null;
    connectionType?: ConnectionType | null;
    database?: string | null;
    activeSchema?: string | null;
    candidateTables?: InlineAskInput['candidateTables'];
    schemaContext?: string | null;
    model?: string | null;
};

export const POST = withOrganizationPermission('work.write', async ({ req, organizationId, userId, access }) => {
    const locale = await getServerLocale();

    try {
        const body = (await req.json()) as InlineAskRequestBody;
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : '';

        if (!prompt || !connectionId) {
            return new NextResponse(translate(locale, 'SqlConsole.Copilot.Errors.InvalidRequest'), { status: 400 });
        }

        const input: InlineAskInput = {
            tabId: body.tabId,
            prompt,
            clarification: body.clarification,
            editorSql: typeof body.editorSql === 'string' ? body.editorSql : '',
            connectionId,
            dialect: normalizeSqlDialect(body.connectionType ?? undefined),
            database: body.database ?? null,
            activeSchema: body.activeSchema ?? null,
            candidateTables: body.candidateTables ?? null,
            schemaContext: body.schemaContext ?? null,
            model: body.model ?? null,
        };

        const actor = access ? await createUserActionContext({ organizationId, userId, req, access, body: { currentConnectionId: input.connectionId } }) : undefined;
        const result = await runInlineAskSqlGeneration(input, { locale, organizationId, userId, req, actor });

        return NextResponse.json({
            sql: result.fixedSql,
            sqlDraftProof: result.sqlDraftProof,
            title: result.title,
            explanation: result.explanation,
            risk: result.risk,
            needsClarification: result.needsClarification,
            choices: result.choices,
            knowledgeCitations: result.knowledgeCitations,
        });
    } catch (e: any) {
        const rawMessage = typeof e?.message === 'string' ? e.message : '';
        if (isLocalMissingAiEnvError(e)) {
            return NextResponse.json(
                {
                    code: 'MISSING_AI_ENV',
                    message: translate(locale, 'SqlConsole.Copilot.Errors.MissingAiEnv'),
                },
                { status: 500 },
            );
        }

        const message = rawMessage || translate(locale, 'SqlConsole.Copilot.Errors.InternalError');
        return new NextResponse(message, { status: 500 });
    }
});
