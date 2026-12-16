import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import type { GuestTrial } from './guest-trial';

// Do not let the SDK fetch an attachment URL on behalf of a trial user.
export const guestCallOptions = {
    maxRetries: 0,
    experimental_download: async (urls: readonly unknown[]): Promise<never[]> => {
        if (urls.length) throw new Error('Guest URL downloads are disabled');
        return [];
    },
};

const guestModels = new WeakSet<object>();
export function markGuestModel(model: LanguageModelV4) {
    guestModels.add(model);
    return model;
}
export function isGuestModel(model: unknown) {
    return typeof model === 'object' && model !== null && guestModels.has(model);
}

function tokens(usage: LanguageModelV4Usage) {
    return { inputTokens: usage.inputTokens.total, outputTokens: usage.outputTokens.total };
}

// Only forward portable call options. Model, provider-specific settings, network headers
// and tool execution belong to the serving deployment.
function restrict(options: LanguageModelV4CallOptions) {
    const { prompt, tools, temperature, stopSequences, topP, topK, presencePenalty, frequencyPenalty, responseFormat, seed, toolChoice } = options;
    if (!Array.isArray(prompt) || (tools && (!Array.isArray(tools) || tools.some(t => t.type !== 'function')))) throw new Error('Invalid guest request');
    return JSON.parse(
        JSON.stringify({ prompt, tools, temperature, stopSequences, topP, topK, presencePenalty, frequencyPenalty, responseFormat, seed, toolChoice }, (key, value) =>
            key === 'providerOptions' ? undefined : value,
        ),
    ) as LanguageModelV4CallOptions;
}

export function createGuestModel(trial: GuestTrial, model: LanguageModelV4): LanguageModelV4 {
    async function prepare(options: LanguageModelV4CallOptions) {
        options.abortSignal?.throwIfAborted();
        const input = restrict(options);
        const reservation = await trial.reserve({ input, maxOutputTokens: options.maxOutputTokens });
        let settled: Promise<void> | undefined;
        const settle = (usage?: Parameters<typeof reservation.settle>[0]) => (settled ??= reservation.settle(usage));
        if (options.abortSignal?.aborted) {
            await settle({ totalTokens: 0 });
            options.abortSignal.throwIfAborted();
        }
        return { call: { ...input, maxOutputTokens: reservation.maxOutputTokens, abortSignal: options.abortSignal }, settle };
    }
    return markGuestModel({
        specificationVersion: 'v4',
        provider: model.provider,
        modelId: model.modelId,
        supportedUrls: {},
        async doGenerate(options) {
            const { call, settle } = await prepare(options);
            try {
                const result = await model.doGenerate(call);
                await settle(tokens(result.usage));
                const { content, finishReason, usage, warnings } = result;
                return { content, finishReason, usage, warnings };
            } catch (error) {
                await settle({ outputTokens: 0 });
                throw error;
            }
        },
        async doStream(options) {
            const { call, settle } = await prepare(options);
            const signal = call.abortSignal;
            try {
                const reader = (await model.doStream(call)).stream.getReader();
                let bytes = 0;
                const finalize = (usage?: LanguageModelV4Usage) => {
                    signal?.removeEventListener('abort', abort);
                    return settle(usage ? tokens(usage) : { outputTokens: Math.ceil(bytes / 3) });
                };
                const cancel = async (reason: unknown) => {
                    await Promise.all([finalize(), reader.cancel(reason)]);
                };
                function abort() {
                    void cancel(signal?.reason).catch(() => undefined);
                }
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) abort();
                return {
                    stream: new ReadableStream<LanguageModelV4StreamPart>({
                        async pull(controller) {
                            try {
                                let next = await reader.read();
                                while (!signal?.aborted && !next.done && next.value.type === 'raw') next = await reader.read();
                                const { done, value } = next;
                                if (done || signal?.aborted) {
                                    await finalize();
                                    controller.close();
                                    return;
                                }
                                if (value.type === 'finish') await finalize(value.usage);
                                if (value.type === 'error') {
                                    await cancel('provider error');
                                    controller.enqueue({ type: 'error', error: new Error('AI_GUEST_UNAVAILABLE') });
                                    controller.close();
                                    return;
                                }
                                if ('delta' in value && typeof value.delta === 'string') bytes += Buffer.byteLength(value.delta);
                                controller.enqueue(value);
                            } catch {
                                await finalize();
                                controller.error(new Error('AI_GUEST_UNAVAILABLE'));
                            }
                        },
                        cancel,
                    }),
                };
            } catch (error) {
                await settle({ outputTokens: 0 });
                throw error;
            }
        },
    });
}
