import 'server-only';

import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { generateStructuredJson } from '@/lib/ai/structured-output';
import { resolveAiLanguageModel } from '@/lib/ai/execution/resolver';
import { compileSystemPrompt } from '@/lib/ai/model/compile-system';
export { parseJsonFromModelText } from '@/lib/ai/core/clean-json';
import { isAiSetupError } from '@/lib/ai/errors';
export { isAiSetupError };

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
    };
}) {
    const { prompt, schema, temperature = 0, maxOutputTokens, maxRetries = 1, model: requestedModel, context } = args;

    const { model, preset, modelName, providerKey, gateway } = await resolveAiLanguageModel({
        role: 'action',
        organizationId: context?.organizationId ?? null,
        requestedModel,
        req: context?.req,
    });

    return generateStructuredJson({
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
    });
}
