import 'server-only';

import type { CopilotFixInput } from '@/app/(app)/[organization]/[connectionId]/chatbot/copilot/types/copilot-fix-input';
import { ActionContext } from '../types';
import { Locale, routing } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';

export function toActionContext(input: CopilotFixInput, locale?: Locale, identity?: { organizationId?: string; userId?: string }): ActionContext {
    if (input.surface !== 'sql') {
        const resolvedLocale = locale ?? routing.defaultLocale;
        throw new Error(translate(resolvedLocale, 'SqlConsole.Copilot.Errors.UnsupportedSurface'));
    }

    const exec = input.lastExecution;

    return {
        organizationId: identity?.organizationId,
        userId: identity?.userId,
        connectionId: input.meta?.connectionId,
        dialect: exec.dialect ?? 'unknown',
        sql: exec.sql,
        instruction: input.instruction,
        database: exec.database ?? undefined,
        activeSchema: input.activeSchema ?? undefined,
        candidateTables: input.candidateTables ?? undefined,
        schemaContext: input.schemaContext ?? undefined,
        locale,
        model: input.model ?? null,
        error: exec.error
            ? {
                  message: exec.error.message,
                  code: exec.error.code ?? undefined,
              }
            : undefined,
    };
}
