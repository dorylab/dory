import 'server-only';

import { NextResponse } from 'next/server';
import { runQuickActionServer } from '@/lib/copilot/action/server/runQuickActionServer';
import type { ActionIntent } from '@/lib/copilot/action/types';
import type { CopilotFixInput } from '@/app/(app)/[organization]/[connectionId]/chatbot/copilot/types/copilot-fix-input';
import { getServerLocale } from '@dory/i18n/server';
import { translate } from '@dory/i18n/translate';
import { createUserActionContext } from '@/lib/actions/server/context.shared';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { isLocalMissingAiEnvError } from '@/lib/ai/execution/route-dispatch';

export const POST = withOrganizationPermission('work.write', async ({ req, organizationId, userId, access }) => {
    const locale = await getServerLocale();
    try {
        const body = (await req.json()) as { intent?: ActionIntent; input?: CopilotFixInput; model?: string | null };

        if (!body?.intent || !body?.input) {
            return new NextResponse(translate(locale, 'SqlConsole.Copilot.Errors.InvalidRequest'), { status: 400 });
        }

        const input = body.input;
        const requestedModelFromBody = input.model ?? body.model ?? null;
        const actor = access ? await createUserActionContext({ organizationId, userId, req, access, body: { currentConnectionId: input.meta?.connectionId } }) : undefined;
        const result = await runQuickActionServer(body.intent, { ...input, model: requestedModelFromBody }, { locale, organizationId, userId, req, actor });
        return NextResponse.json(result);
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
