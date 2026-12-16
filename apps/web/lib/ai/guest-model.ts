import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import type { GuestTrial } from './guest-trial';
import { guestToolPreview } from './guest-tool-preview';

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

// A successful finish can lack usage. Retain byte counts only, so a short answer
// doesn't consume the entire output reservation when the provider omits totals.
function trackOutput(maxOutputTokens: number) {
    let textBytes = 0;
    let reasoningBytes = 0;
    const toolBytes = new Map<string, number>();
    return {
        record(part: LanguageModelV4Content | LanguageModelV4StreamPart) {
            if (part.type === 'text') textBytes += Buffer.byteLength(part.text);
            if (part.type === 'text-delta') textBytes += Buffer.byteLength(part.delta);
            if (part.type === 'reasoning') reasoningBytes += Buffer.byteLength(part.text);
            if (part.type === 'reasoning-delta') reasoningBytes += Buffer.byteLength(part.delta);
            if (part.type === 'tool-input-start') toolBytes.set(part.id, Buffer.byteLength(part.toolName));
            if (part.type === 'tool-input-delta') toolBytes.set(part.id, (toolBytes.get(part.id) ?? 0) + Buffer.byteLength(part.delta));
            // A completed call repeats the arguments already emitted as deltas.
            if (part.type === 'tool-call') toolBytes.set(part.toolCallId, Buffer.byteLength(part.toolName) + Buffer.byteLength(part.input));
        },
        tokens(usage?: LanguageModelV4Usage) {
            const reported = usage?.outputTokens;
            let bytes = textBytes;
            for (const size of toolBytes.values()) bytes += size;
            const text = reported?.text ?? Math.ceil(bytes / 3);
            const reasoning = reported?.reasoning ?? Math.ceil(reasoningBytes / 3);
            const outputTokens = reported?.total ?? Math.min(maxOutputTokens, text + reasoning);
            return usage ? { inputTokens: usage.inputTokens?.total, outputTokens } : { outputTokens };
        },
    };
}

// Only forward portable call options. Model, provider-specific settings, network headers
// and tool execution belong to the serving deployment.
function restrict(options: LanguageModelV4CallOptions) {
    const { prompt, tools, temperature, stopSequences, topP, topK, presencePenalty, frequencyPenalty, responseFormat, seed, toolChoice } = options;
    if (!Array.isArray(prompt) || (tools && (!Array.isArray(tools) || tools.some(t => t.type !== 'function')))) throw new Error('Invalid guest request');
    return JSON.parse(
        JSON.stringify(
            { prompt: guestToolPreview(prompt), tools, temperature, stopSequences, topP, topK, presencePenalty, frequencyPenalty, responseFormat, seed, toolChoice },
            (key, value) => (key === 'providerOptions' ? undefined : value),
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
                const output = trackOutput(call.maxOutputTokens);
                if (result.usage?.outputTokens?.total == null) result.content.forEach(output.record);
                await settle(output.tokens(result.usage));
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
                const output = trackOutput(call.maxOutputTokens);
                const finalize = (usage?: LanguageModelV4Usage) => {
                    signal?.removeEventListener('abort', abort);
                    return settle(output.tokens(usage));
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
                                output.record(value);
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
