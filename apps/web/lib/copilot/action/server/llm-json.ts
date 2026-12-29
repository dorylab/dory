import 'server-only';

import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { isAiQuotaExceededError } from '@/lib/ai/usage-quota';
import { generateStructuredJson } from '@/lib/ai/structured-output';
import { resolveAiLanguageModel } from '@/lib/ai/execution/resolver';
import { compileSystemPrompt } from '@/lib/ai/model/compile-system';
export { parseJsonFromModelText } from '@/lib/ai/core/clean-json';
import { isAiSetupError } from '@/lib/ai/errors';
export { isAiSetupError };

export class PrivateContextUnavailable extends Error {}

export async function runLLMJson<T extends z.ZodTypeAny>(args: {
    prompt: string;
    schema: T;
    temperature?: number;
    maxOutputTokens?: number;
    maxRetries?: number;
    model?: string | null;
    context?: {
        organizationId?: string | null;
        userId?: string | null;
        req?: NextRequest | null;
        feature?: string;
        privateContext?: boolean;
    };
}) {
    const { prompt, schema, temperature = 0, maxOutputTokens, maxRetries = 1, model: requestedModel, context } = args;

    const { model, preset, modelName, providerKey, gateway, supportsPrivateContext } = await resolveAiLanguageModel({
        role: 'action',
        organizationId: context?.organizationId ?? null,
        requestedModel,
        req: context?.req,
        traceIdentity: context?.privateContext ? { userId: context.userId, captureContent: false } : undefined,
    });

    if (context?.privateContext && supportsPrivateContext === false) throw new PrivateContextUnavailable();
    return generateStructuredJson({
        captureContent: !context?.privateContext,
        model,
        schema,
        prompt,
        instructions: compileSystemPrompt(preset.system),
        temperature: temperature ?? preset.temperature,
        maxOutputTokens: maxOutputTokens ?? preset.maxOutputTokens,
        abortSignal: context?.req?.signal,
        formatRetries: maxRetries,
        context: {
            organizationId: context?.organizationId ?? null,
            userId: context?.userId ?? null,
            feature: context?.feature ?? 'copilot_action',
            model: modelName,
            provider: providerKey ?? undefined,
            gateway: gateway ?? undefined,
        },
    }).catch((error: unknown) => {
        context?.req?.signal?.throwIfAborted();
        if (!context?.privateContext || isAiSetupError(error) || isAiQuotaExceededError(error) || (error instanceof Error && error.message.startsWith('AI_GUEST_'))) throw error;
        throw new Error('Copilot could not complete the request.');
    });
}
