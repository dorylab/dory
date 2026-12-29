import { ActionError, type ActionContext } from '@dory/actions';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { z } from 'zod';

import { generateLearning, learningPreviewInput, learningUpdate, previewLearning, type LearningContext } from '@/lib/server/knowledge-memory/learn';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData } from '../../policies';
import type { WebActionServices } from '../../types';
import { normalizeLocale, rethrowAiSetupError } from '../ai/shared';

type Context = ActionContext<WebActionServices>;

async function failure(error: unknown): Promise<never> {
    const { isAiQuotaExceededError } = await import('@/lib/ai/usage-quota');
    if (error instanceof Error && error.message === 'MEMORY_LEARNING_UNSUPPORTED_PROVIDER') {
        throw new ActionError('ACTION_EXECUTION_FAILED', 'MEMORY_LEARNING_UNSUPPORTED_PROVIDER', { status: 409 });
    }
    rethrowAiSetupError(error);
    if (isAiQuotaExceededError(error)) throw new ActionError('ACTION_EXECUTION_FAILED', 'AI_QUOTA_EXCEEDED', { status: 429 });
    if (error instanceof ActionError && error.message === 'MEMORY_PREVIEW_EXPIRED') throw error;
    // SDK and database errors can include raw prompts, provider responses and SQL.
    throw new ActionError('ACTION_EXECUTION_FAILED', 'MEMORY_LEARNING_FAILED');
}

async function resolveLearning(ctx: Context, connectionId: string) {
    const {
        organizationId,
        userId,
        services: { db, req },
    } = ctx;
    const connection = await db.connections.getById(organizationId, connectionId);
    if (!connection) throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Data source unavailable.');
    const { resolveAiLanguageModel } = await import('@/lib/ai/execution/resolver');
    const ai = await resolveAiLanguageModel({ role: 'action', purpose: 'memory-learning', organizationId, db, req, traceIdentity: { userId, captureContent: false } });
    // CLI agents can run multiple model turns or queue prompts on a bridge.
    if (ai.transport === 'local' && (isLocalAiAgentProvider(ai.providerKey) || (typeof ai.model === 'object' && isLocalAiAgentProvider(ai.model.provider)))) {
        throw new Error('MEMORY_LEARNING_UNSUPPORTED_PROVIDER');
    }
    const learning: LearningContext = {
        scope: { organizationId, userId, connectionId },
        store: db.knowledge.memory,
        dialect: connection.connection.type,
        locale: normalizeLocale(ctx.locale),
        model: {
            name: ai.transport === 'cloud' ? 'Dory AI (action)' : ai.modelName,
            provider: ai.providerKey,
            modelId: ai.modelName,
            endpoint: ai.transport === 'cloud' ? ai.cloudApiBaseUrl : null,
            configId: ai.organizationProviderId,
            transport: ai.transport,
            guest: Boolean(ai.guest),
            maxOutputTokens: ai.preset.maxOutputTokens,
        },
        signal: req?.signal,
    };
    return { ai, learning };
}

const shared = {
    domain: 'knowledge',
    actors: ['user'],
    permissions: [...readConnection, ...readData, { resource: 'sql', action: 'read' }],
    scopes: ['query:read', 'analysis:run'],
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;

export const memoryLearningActions = [
    defineWebAction({
        ...shared,
        id: 'knowledge.previewMemoryLearning',
        kind: 'query',
        risk: 'read',
        inputSchema: learningPreviewInput,
        outputSchema: z.object({
            token: z.string(),
            model: z.string(),
            queries: z.array(z.object({ sql: z.string(), database: z.string().nullable(), occurrences: z.int().positive() })).max(20),
            memory: z.string(),
            total: z.int().nonnegative(),
            inputTokens: z.int().nonnegative(),
            outputTokens: z.int().positive(),
        }),
        handler: async (ctx, input) => {
            try {
                const { learning } = await resolveLearning(ctx, input.connectionId);
                return await previewLearning(learning, input.days);
            } catch (error) {
                return failure(error);
            }
        },
    }),
    defineWebAction({
        ...shared,
        id: 'knowledge.generateMemoryLearning',
        kind: 'command',
        risk: 'low',
        inputSchema: z.object({ connectionId: learningPreviewInput.shape.connectionId, token: z.string().min(1).max(2048) }).strict(),
        outputSchema: z.object({ revision: z.int().positive().nullable(), contentText: z.string(), updates: z.array(learningUpdate) }),
        handler: async (ctx, input) => {
            try {
                const { ai, learning } = await resolveLearning(ctx, input.connectionId);
                return await generateLearning(learning, input.token, async ({ requestId, ...request }) => {
                    const [{ generateText }, { Output }] = await Promise.all([import('@/lib/ai/gateway'), import('ai')]);
                    const result = await generateText({
                        ...request,
                        model: ai.model,
                        output: Output.json(),
                        maxRetries: 0,
                        temperature: 0,
                        timeout: 90_000,
                        abortSignal: learning.signal,
                        captureContent: false,
                        context: {
                            organizationId: ctx.organizationId,
                            userId: ctx.userId,
                            requestId,
                            feature: 'memory_learning',
                            model: learning.model.name,
                            provider: ai.providerKey,
                            gateway: ai.gateway,
                        },
                    });
                    if (result.finishReason !== 'stop') throw new Error('MEMORY_INVALID_PROPOSAL');
                    return result.output;
                });
            } catch (error) {
                return failure(error);
            }
        },
    }),
];
