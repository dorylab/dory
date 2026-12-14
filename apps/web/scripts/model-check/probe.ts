import { modelErrorKind } from '../../lib/ai/model-errors';
import { randomBytes } from 'node:crypto';
import { isStepCount, streamText, tool } from 'ai';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { z } from 'zod';
import { AI_PROVIDER_DEFAULT_BASE_URLS, AI_PROVIDER_MODEL_OPTIONS, isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import snapshot from '../../lib/ai/model/cloudflare-work-models.json';
import { getChatModelForProviderConfig } from '../../lib/ai/model/providers';
import { cloudflareCatalogChatModel } from '../../lib/ai/model/providers/cloudflare';
import { fixture } from './fixtures';

export type Route = { provider: string; model: string; catalog?: boolean };
export function eligible(model: string, label = '') {
    return /^[\w@][\w@./:-]*$/.test(model) && !/gpt|codex/i.test(model + ' ' + label) && !/(^|\/)(auto|default|router)$/i.test(model);
}

export function routes(): Route[] {
    const entries: Route[] = snapshot.filter(row => eligible(row.id, row.label)).map(row => ({ provider: 'cloudflare', model: row.id, catalog: row.api === 'catalog' }));
    for (const [provider, models] of Object.entries(AI_PROVIDER_MODEL_OPTIONS)) {
        if (isLocalAiAgentProvider(provider)) continue;
        for (const { value, label } of models) if (eligible(value, label)) entries.push({ provider, model: value });
    }
    return entries;
}

export function adapter(route: Route, apiKey: string, baseURL?: string): LanguageModelV4 {
    if (!eligible(route.model) || isLocalAiAgentProvider(route.provider)) throw new Error('excluded');
    if (route.catalog) return cloudflareCatalogChatModel(route.model, { apiKey, baseURL });
    return getChatModelForProviderConfig({ providerKey: route.provider, modelName: route.model, apiKey, baseURL });
}

export function classify(error: unknown) {
    const e = error as { statusCode?: number; code?: string; message?: string; responseBody?: string; name?: string };
    const details = [e?.code, e?.message, e?.responseBody].join(' ');
    if (/without a finish reason/i.test(details)) return 'interrupted';
    if (/empty cloud model stream/i.test(details)) return 'empty-output';
    const kind = modelErrorKind(error);
    if (kind) return kind;
    if (/timeout|abort/i.test(e?.name + ' ' + details)) return 'timeout';
    if (e?.statusCode && e.statusCode >= 500) return 'upstream';
    if (/fetch failed|socket|network|ECONN|ENOTFOUND/i.test(details)) return 'network';
    return 'stream-error';
}

export async function probe(model: LanguageModelV4, marker = randomBytes(6).toString('hex')) {
    let calls = 0;
    let text = '';
    let failure: string | undefined;
    let finish = '';
    let steps = 0;
    const result = streamText({
        model,
        prompt: 'Call lookup exactly once with key "sample". Then reply with only the exact code returned by the tool.',
        tools: {
            lookup: tool({
                description: 'Look up the exact code for the sample key. Return the result unchanged.',
                inputSchema: z.object({ key: z.literal('sample') }),
                execute: async ({ key }) => {
                    if (++calls !== 1 || key !== 'sample') {
                        failure = 'invalid-tool-input';
                        return 'invalid';
                    }
                    return marker;
                },
            }),
        },
        stopWhen: [isStepCount(2), () => Boolean(failure)],
        temperature: 0.7,
        maxOutputTokens: 512,
        maxRetries: 0,
        streamRetries: 0,
        timeout: { stepMs: 45_000 },
        onError: ({ error }) => {
            failure ??= classify(error);
        },
    });
    try {
        for await (const part of result.fullStream) {
            if (part.type === 'error') failure ??= classify(part.error);
            if (part.type === 'abort') failure ??= 'timeout';
            if (part.type === 'tool-error' || (part.type === 'tool-call' && part.invalid)) failure ??= 'invalid-tool-input';
            if (part.type === 'start-step') {
                steps++;
                text = '';
            }
            if (part.type === 'text-delta') text += part.text;
            if (part.type === 'finish') finish = part.finishReason;
        }
    } catch (error) {
        failure ??= classify(error);
    }
    const passed = steps === 2 && calls === 1 && text.trim() === marker && finish === 'stop';
    let status = failure ?? 'pass';
    if (!failure && !passed) {
        if (finish === 'length') status = 'output-limit';
        else if (!text) status = 'empty-output';
        else if (!calls) status = 'missing-tool';
        else if (!finish || finish === 'error') status = 'interrupted';
        else status = 'wrong-result';
    }
    return { status, steps, tool: calls === 1 && !failure?.includes('tool-input'), text: Boolean(text), returned: steps === 2 && text.trim() === marker };
}

// Run sequentially in a dedicated process so no real HTTP requests can escape the fixture.
export async function offline(route: Route) {
    const original = globalThis.fetch;
    const marker = randomBytes(6).toString('hex');
    let count = 0;
    let violation = '';
    globalThis.fetch = async (input, init) => {
        try {
            return fixture(route, String(input), init!, count++ === 1, marker);
        } catch (error) {
            violation = (error as Error).message.split('\n')[0];
            throw error;
        }
    };
    try {
        const url =
            route.provider === 'cloudflare'
                ? 'https://gateway.ai.cloudflare.com/v1/account/work/compat'
                : AI_PROVIDER_DEFAULT_BASE_URLS[route.provider as keyof typeof AI_PROVIDER_DEFAULT_BASE_URLS] || 'https://fixture.invalid/v1';
        const outcome = await probe(adapter(route, 'fixture', url), marker);
        return { ...outcome, status: violation || (count === 2 || outcome.status !== 'pass' ? outcome.status : 'request-count') };
    } finally {
        globalThis.fetch = original;
    }
}
