import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import { wrapLanguageModel } from 'ai';
import { after } from 'next/server';
import { traceInput, traceOutput } from './langfuse-content';
import type { AiExecutionSource } from './model/execution-policy';

export type TraceIdentity = { userId?: string | null; sessionId?: string | null };

export function desktopTraceIdentity(userId: string, chatId: unknown, loginId?: string): TraceIdentity {
    // A forwarded conversation ID is only a grouping hint. Scope it to the verified caller.
    const sessionId = typeof chatId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(chatId) ? `desktop:${userId}:${chatId}` : loginId;
    return { userId, sessionId };
}

async function createTracing() {
    const [{ LangfuseSpanProcessor }, { BasicTracerProvider }] = await Promise.all([import('@langfuse/otel'), import('@opentelemetry/sdk-trace-base')]);
    const processor = new LangfuseSpanProcessor({
        publicKey: process.env.LANGFUSE_PUBLIC_KEY?.trim(),
        secretKey: process.env.LANGFUSE_SECRET_KEY?.trim(),
        baseUrl: process.env.LANGFUSE_BASE_URL?.trim().replace(/\/+$/, '') || 'https://us.cloud.langfuse.com',
        environment:
            process.env.LANGFUSE_TRACING_ENVIRONMENT?.trim() ||
            (process.env.VERCEL_ENV === 'preview' ? 'preview' : process.env.NODE_ENV === 'production' ? 'production' : 'development'),
        mediaUploadEnabled: false,
        shouldExportSpan: ({ otelSpan }) => otelSpan.instrumentationScope.name === 'dory.hosted-ai',
    });
    // A private provider keeps unrelated SDK calls (including BYOK) out of Langfuse.
    const provider = new BasicTracerProvider({ spanProcessors: [processor] });
    return { tracer: provider.getTracer('dory.hosted-ai'), processor };
}

let tracing: ReturnType<typeof createTracing> | undefined;

async function startGeneration(
    model: LanguageModelV4,
    feature: string,
    streaming: boolean,
    identity: TraceIdentity,
    { abortSignal: signal, headers, prompt }: LanguageModelV4CallOptions,
) {
    // Low-level proxy requests may override credentials in per-call headers.
    if (headers && Object.keys(headers).some(key => /authorization|api[-_]?key|token|cookie|secret/i.test(key))) return;
    try {
        const { tracer, processor } = await (tracing ??= createTracing());
        if (process.env.VERCEL) {
            after(() => processor.forceFlush().catch(() => console.warn('[langfuse] Trace export failed')));
        }
        const capture = process.env.LANGFUSE_CAPTURE_CONTENT !== 'false';
        const input = capture ? traceInput(prompt) : undefined;
        const output = capture ? traceOutput() : undefined;
        const span = tracer.startSpan(
            feature,
            {
                attributes: {
                    'langfuse.trace.name': feature,
                    'user.id': identity.userId ?? undefined,
                    'session.id': identity.sessionId ?? undefined,
                    'langfuse.trace.input': input,
                    'langfuse.observation.input': input,
                    'langfuse.observation.type': 'generation',
                    'langfuse.observation.model.name': model.modelId,
                    'langfuse.observation.metadata.provider': model.provider,
                    'langfuse.observation.metadata.streaming': streaming,
                },
            },
            ROOT_CONTEXT,
        );
        const abort = () => end('cancelled');
        function end(status: 'success' | 'error' | 'cancelled', usage?: LanguageModelV4Usage) {
            if (!span.isRecording()) return;
            signal?.removeEventListener('abort', abort);
            span.setAttribute('langfuse.observation.metadata.status', status);
            if (output) {
                const content = output.serialize();
                span.setAttribute('langfuse.trace.output', content);
                span.setAttribute('langfuse.observation.output', content);
            }
            if (usage) span.setAttribute('langfuse.observation.usage_details', JSON.stringify({ input: usage.inputTokens?.total, output: usage.outputTokens?.total }));
            if (status === 'error') {
                span.setAttribute('langfuse.observation.level', 'ERROR');
                span.setStatus({ code: SpanStatusCode.ERROR });
            }
            span.end();
        }
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        return { end, output };
    } catch {
        console.warn('[langfuse] Tracing initialization failed');
        return undefined;
    }
}

// The Desktop proxy calls doGenerate/doStream directly, bypassing AI SDK telemetry callbacks.
// Use only the credential source resolved by the server, never a client-supplied provider label.
export function withHostedAiTracing(model: LanguageModelV4, source: AiExecutionSource, feature: string, identity: TraceIdentity = {}): LanguageModelV4 {
    if (source !== 'global' || isLocalAiAgentProvider(model.provider) || (getRuntimeForServer() ?? 'web') !== 'web') return model;
    if (!process.env.LANGFUSE_PUBLIC_KEY?.trim() || !process.env.LANGFUSE_SECRET_KEY?.trim()) return model;

    return wrapLanguageModel({
        model,
        middleware: {
            specificationVersion: 'v4',
            async wrapGenerate({ doGenerate, params }) {
                const trace = await startGeneration(model, feature, false, identity, params);
                try {
                    const result = await doGenerate();
                    if (trace?.output) result.content.forEach(trace.output.record);
                    trace?.end(result.finishReason.unified === 'error' ? 'error' : 'success', result.usage);
                    return result;
                } catch (error) {
                    trace?.end('error');
                    throw error;
                }
            },
            async wrapStream({ doStream, params }) {
                const trace = await startGeneration(model, feature, true, identity, params);
                try {
                    const result = await doStream();
                    if (!trace) return result;
                    const { end, output } = trace;
                    const reader = result.stream.getReader();
                    const stream = new ReadableStream<LanguageModelV4StreamPart>({
                        async pull(controller) {
                            try {
                                const { done, value } = await reader.read();
                                if (done) {
                                    end('success');
                                    controller.close();
                                    return;
                                }
                                output?.record(value);
                                if (value.type === 'finish') end(value.finishReason.unified === 'error' ? 'error' : 'success', value.usage);
                                if (value.type === 'error') end('error');
                                controller.enqueue(value);
                            } catch (error) {
                                end('error');
                                controller.error(error);
                            }
                        },
                        cancel(reason) {
                            end('cancelled');
                            return reader.cancel(reason);
                        },
                    });
                    return { ...result, stream };
                } catch (error) {
                    trace?.end('error');
                    throw error;
                }
            },
        },
    });
}
