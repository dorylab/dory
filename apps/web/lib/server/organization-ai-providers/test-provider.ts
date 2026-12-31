import { randomUUID } from 'node:crypto';
import { generateText, Output, stepCountIs, streamText, tool, type LanguageModel } from 'ai';
import { z } from 'zod';

import type { OrganizationAiProviderType } from '@dory/database/postgres/impl/organization-ai-providers';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { getChatModelForProviderConfig } from '@/lib/ai/model/providers';
import { modelErrorDetails, modelErrorKind } from '@/lib/ai/model-errors';

export type OrganizationAiProviderTestInput = {
    provider: OrganizationAiProviderType;
    model: string;
    baseUrl?: string | null;
    apiKey?: string | null;
    organizationId?: string | null;
    signal?: AbortSignal;
};

export type ProviderCapabilities = Record<'Connectivity' | 'Text' | 'Stream' | 'Tools' | 'Structured', 'Passed' | 'Failed' | 'Unknown'>;

export async function testOrganizationAiProviderConfig(input: OrganizationAiProviderTestInput) {
    const model = getChatModelForProviderConfig({
        providerKey: input.provider,
        modelName: input.model,
        apiKey: input.apiKey,
        baseURL: input.baseUrl,
        organizationId: input.organizationId,
    });
    return probeProviderCapabilities(model, input.signal, isLocalAiAgentProvider(input.provider));
}

export async function probeProviderCapabilities(model: LanguageModel, signal?: AbortSignal, localAgent = false): Promise<ProviderCapabilities> {
    const deadline = AbortSignal.timeout(45_000);
    const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const call = { model, abortSignal, maxOutputTokens: 2048, maxRetries: 0 };
    const prompt = 'Reply with OK only.';
    const text = await generateText({ ...call, prompt });
    const result: ProviderCapabilities = {
        Connectivity: 'Passed',
        Text: text.finishReason === 'stop' && /^OK[.!]?$/i.test(text.text.trim()) ? 'Passed' : 'Failed',
        Stream: 'Unknown',
        Tools: 'Unknown',
        Structured: 'Unknown',
    };
    // Local agent tools run via MCP, not the provider's native tool protocol.
    if (localAgent || result.Text === 'Failed') return result;

    let blocked = false;
    async function check(key: 'Stream' | 'Tools' | 'Structured', probe: () => Promise<boolean>) {
        if (blocked || abortSignal.aborted) return;
        try {
            result[key] = (await probe()) ? 'Passed' : 'Failed';
        } catch (error) {
            if (abortSignal.aborted) return;
            const kind = modelErrorKind(error);
            blocked = kind === 'access-denied' || kind === 'quota' || kind === 'rate-limit';
            result[key] = blocked ? 'Unknown' : 'Failed';
        }
    }

    await check('Stream', async () => {
        const response = streamText({ ...call, prompt, onError: () => {} });
        let value = '';
        let finished = false;
        for await (const part of response.fullStream) {
            if (part.type === 'error') throw part.error;
            if (part.type === 'text-delta') value += part.text;
            if (part.type === 'finish') finished = part.finishReason === 'stop';
        }
        return finished && /^OK[.!]?$/i.test(value.trim());
    });
    await check('Tools', async () => {
        const token = randomUUID().slice(0, 8);
        let calls = 0;
        const response = await generateText({
            ...call,
            prompt: 'Call readProbe with id 1 once, then reply with its returned token only.',
            stopWhen: stepCountIs(2),
            tools: {
                readProbe: tool({
                    description: 'Returns a synthetic test token.',
                    inputSchema: z.object({ id: z.literal(1) }),
                    execute: async () => {
                        calls++;
                        return { token };
                    },
                }),
            },
            prepareStep: ({ stepNumber }) => (stepNumber === 0 ? {} : { activeTools: [] }),
        });
        return calls === 1 && response.steps.length === 2 && response.finishReason === 'stop' && response.text.trim() === token;
    });
    await check('Structured', async () => {
        // The random value is present only in the schema. Plain text echo or ignored responseFormat cannot pass.
        const token = randomUUID().slice(0, 8);
        const response = await generateText({
            ...call,
            prompt: 'Produce a JSON object with the token required by the response schema.',
            output: Output.object({ schema: z.object({ token: z.enum([token]) }).strict() }),
        });
        return response.finishReason === 'stop' && response.output.token === token;
    });
    signal?.throwIfAborted();
    return result;
}

export function getOrganizationAiProviderTestErrorMessage(error: unknown): string {
    return modelErrorDetails(error).message;
}
