'use client';

import { useAiAvailability } from '@/lib/client/ai-availability';
import { aiErrorMessage } from '@/lib/ai/errors';
import { useGuestAi } from '@/components/guest-ai';
import { useCallback } from 'react';

import { snapshotSourceHeaders } from '@/lib/actions/client';
import type { ClarificationReply } from '@/lib/copilot/action/types';
import { authFetch } from '@/lib/client/auth-fetch';
import type { ConnectionType } from '@dory/shared/types/connections';
import type { CopilotEnvelopeV1 } from '../../chatbot/copilot/types/copilot-envelope';

type GenerateSqlFromPromptInput = {
    prompt: string;
    snapshotSessionId?: string;
    clarification?: ClarificationReply;
    connectionId: string | null;
    connectionType: ConnectionType | null;
    database: string | null;
    activeSchema: string | null;
    schemaContext?: string;
    candidateTables?: Array<{
        database?: string | null;
        schema?: string | null;
        name: string;
    }>;
    tabId: string;
    copilotEnvelope: CopilotEnvelopeV1;
    errorMessage: string;
};

export function useSqlInlineAskAI() {
    const { message: aiMessage } = useGuestAi();
    const { confirm, needsSetup, canManage, consentRequired, handleError, clearSetup } = useAiAvailability();
    const generateSqlFromPrompt = useCallback(
        async (input: GenerateSqlFromPromptInput) => {
            const { prompt, connectionId, connectionType, database, activeSchema, candidateTables, copilotEnvelope, errorMessage } = input;

            const trimmedPrompt = prompt.trim();
            if (!trimmedPrompt) {
                throw new Error(errorMessage);
            }

            if (!(await confirm())) return null;
            const res = await authFetch('/api/copilot/action/inline-ask', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(await snapshotSourceHeaders(input.snapshotSessionId)),
                },
                body: JSON.stringify({
                    prompt: trimmedPrompt,
                    tabId: input.tabId,
                    clarification: input.clarification,
                    editorSql: copilotEnvelope.surface === 'sql' ? copilotEnvelope.context.draft.editorText : '',
                    database,
                    activeSchema,
                    candidateTables,
                    schemaContext: input.schemaContext,
                    connectionId,
                    connectionType,
                }),
            });

            if (!res.ok) {
                const text = await res.text().catch(() => '');
                if (handleError(text)) return null;
                throw new Error(aiMessage(aiErrorMessage(text) || errorMessage));
            }

            const data = (await res.json().catch(() => null)) as {
                sql?: string | null;
                sqlDraftProof?: string;
                explanation?: string;
                needsClarification?: boolean;
                choices?: string[];
            } | null;
            const sql = data?.sql;

            if (!data || (!sql?.trim() && !data.needsClarification)) {
                throw new Error(errorMessage);
            }

            return { ...data, sql: sql?.trim() ?? '' };
        },
        [confirm, handleError, aiMessage],
    );
    return { generateSqlFromPrompt, needsSetup, canManage, consentRequired, clearSetup };
}
