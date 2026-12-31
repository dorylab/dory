import type { DBService } from '@dory/database';
import type { Locale } from '@dory/i18n/routing';
import type { NextRequest } from 'next/server';

import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { resolveAiLanguageModel, type AiLanguageModelExecution } from '@/lib/ai/execution/resolver';
import { generateText } from '@/lib/ai/gateway';
import { workLanguageInstruction } from '@/lib/ai/prompts/tasks/language';
import { completeAgentWorkTitle } from '@/lib/work-documents/work-title';

type WorkTitleOwner = { organizationId: string; userId: string; sessionId: string };
type TitleModel = Pick<AiLanguageModelExecution<'chat'>, 'model' | 'modelName' | 'providerKey' | 'gateway'>;

export async function generateAgentWorkTitle(db: DBService, owner: WorkTitleOwner, prompt: string, locale: Locale, resolveModel: () => TitleModel | Promise<TitleModel>) {
    await completeAgentWorkTitle(db.chat, owner, async () => {
        const execution = await resolveModel();
        const result = await generateText({
            model: execution.model,
            instructions: `Name the work requested by the user. ${workLanguageInstruction(locale)} Return only a concise task title. Do not answer the request. Omit approval and execution status, quotes, Markdown, data source details and explanations. Maximum 40 characters.`,
            prompt: prompt.slice(0, 2000),
            maxOutputTokens: 512,
            abortSignal: AbortSignal.timeout(60_000),
            context: {
                organizationId: owner.organizationId,
                userId: owner.userId,
                feature: 'work_title',
                model: execution.modelName,
                provider: execution.providerKey,
                gateway: execution.gateway,
            },
        });
        return result.text;
    });
}

export async function retryAgentWorkTitle(db: DBService, owner: WorkTitleOwner, locale: Locale, req: NextRequest) {
    const session = await db.chat.readSession(owner);
    if (!session || session.type !== 'global' || session.archivedAt || session.title || session.metadata?.workTitleSource !== 'failed') return;
    const messages = await db.chat.listMessages(owner);
    const prompt = messages
        .filter(message => message.role === 'user')
        .map(message => getChatResponseText(message.parts).trim())
        .find(Boolean);
    if (!prompt) return;
    await generateAgentWorkTitle(db, owner, prompt, locale, () =>
        resolveAiLanguageModel({
            db,
            req,
            role: 'chat',
            traceIdentity: { userId: owner.userId, sessionId: owner.sessionId },
            organizationId: owner.organizationId,
            workModelConfigId: session.settings?.workModelConfigId ?? null,
            workModelId: session.settings?.workModelId,
        }),
    );
}
