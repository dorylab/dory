import type { AnalysisScope } from '@dory/shared/types/work-document';

export type KnowledgeChoice = { id: string; name: string };
export const knowledgeCancelled = 'CHAT_KNOWLEDGE_CANCELLED';

// Only Work intercepts this preflight. The first POST has not persisted a
// message or started a run. Replay the same message, files, references and ID.
export function knowledgeChoiceFetch(
    request: typeof fetch,
    choose: (chatId: string, choices: KnowledgeChoice[], signal?: AbortSignal | null) => Promise<string | null>,
): typeof fetch {
    return async (url, init) => {
        const response = await request(url, init);
        if (response.status !== 409 || typeof init?.body !== 'string') return response;
        const required = await response
            .clone()
            .json()
            .catch(() => null);
        if (required?.error !== 'CHAT_KNOWLEDGE_REQUIRED' || !Array.isArray(required.choices) || !required.choices.length) return response;
        const body: { analysisScope?: AnalysisScope; chatId?: string; requestMessageId?: string } = JSON.parse(init.body);
        if (!body.analysisScope || !body.chatId || !body.requestMessageId || required.messageId !== body.requestMessageId) return response;
        const choices = required.choices.filter(
            (row: unknown): row is KnowledgeChoice =>
                !!row && typeof row === 'object' && 'id' in row && typeof row.id === 'string' && !!row.id && 'name' in row && typeof row.name === 'string',
        );
        if (!choices.length) return response;
        const id = await choose(body.chatId, choices, init.signal);
        if (!id || init.signal?.aborted || !choices.some((item: KnowledgeChoice) => item.id === id)) return new Response(knowledgeCancelled, { status: 409 });
        body.analysisScope = { ...body.analysisScope, knowledgeMode: 'manual', knowledgeModelId: id, knowledgeModelIds: [id] };
        return request(url, { ...init, body: JSON.stringify(body) });
    };
}
