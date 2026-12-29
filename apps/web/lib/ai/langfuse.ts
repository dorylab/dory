import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { ROOT_CONTEXT, SpanStatusCode } from '@opentelemetry/api';
import { wrapLanguageModel } from 'ai';
import { after } from 'next/server';
import { diagnosticCount, diagnosticError, diagnosticLabel, isDiagnosticTool, safeAiDiagnostics } from '@dory/shared/utils/ai-diagnostics';
import type { AiExecutionSource } from './model/execution-policy';

const hostedFeatures = new Set(['chat', 'action', 'explain', 'summarize', 'embedding', 'title', 'column_tagging', 'schema_explanation', 'table_summary', 'result_insights']);

export type TraceIdentity = { userId?: string | null; sessionId?: string | null; captureContent?: false };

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

async function startGeneration(model: LanguageModelV4, role: string, streaming: boolean, identity: TraceIdentity, { abortSignal: signal, headers }: LanguageModelV4CallOptions) {
    // Low-level proxy requests may override credentials in per-call headers.
    if (headers && Object.keys(headers).some(key => /authorization|api[-_]?key|token|cookie|secret/i.test(key))) return;
    try {
        const { tracer, processor } = await (tracing ??= createTracing());
        if (process.env.VERCEL) {
            after(() => processor.forceFlush().catch(() => console.warn('[langfuse] Trace export failed')));
        }
        // The low-level Desktop proxy receives the requested role over HTTP.
        const feature = hostedFeatures.has(role) ? role : 'other';
        const toolNames = new Set<string>();
        function record(part: { type: string; toolName?: string }) {
            if (part.type === 'tool-call' && part.toolName && isDiagnosticTool(part.toolName)) toolNames.add(part.toolName);
        }
        const span = tracer.startSpan(
            feature,
            {
                attributes: {
                    'langfuse.trace.name': feature,
                    'user.id': diagnosticLabel(identity.userId),
                    'session.id': diagnosticLabel(identity.sessionId),
                    'langfuse.observation.type': 'generation',
                    'langfuse.observation.model.name': diagnosticLabel(model.modelId),
                    'langfuse.observation.metadata.provider': diagnosticLabel(model.provider),
                    'langfuse.observation.metadata.streaming': streaming,
                },
            },
            ROOT_CONTEXT,
        );
        const abort = () => end('cancelled');
        function end(status: 'success' | 'error' | 'cancelled', usage?: LanguageModelV4Usage, finishReason?: string, error?: unknown) {
            if (!span.isRecording()) return;
            signal?.removeEventListener('abort', abort);
            span.setAttribute('langfuse.observation.metadata.status', status);
            const diagnostics = safeAiDiagnostics({ toolNames: Array.from(toolNames), finishReason });
            if (diagnostics.toolNames) span.setAttribute('langfuse.observation.metadata.toolNames', diagnostics.toolNames.join(','));
            if (diagnostics.finishReason) span.setAttribute('langfuse.observation.metadata.finishReason', diagnostics.finishReason);
            if (usage) {
                const counts = { input: diagnosticCount(usage.inputTokens?.total), output: diagnosticCount(usage.outputTokens?.total) };
                span.setAttribute('langfuse.observation.usage_details', JSON.stringify(counts));
            }
            if (status === 'error') {
                span.setAttribute('langfuse.observation.metadata.errorCode', diagnosticError(error));
                span.setAttribute('langfuse.observation.level', 'ERROR');
                span.setStatus({ code: SpanStatusCode.ERROR });
            }
            span.end();
        }
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        return { end, record };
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
                    if (trace) result.content.forEach(trace.record);
                    trace?.end(result.finishReason.unified === 'error' ? 'error' : 'success', result.usage, result.finishReason.unified);
                    return result;
                } catch (error) {
                    trace?.end('error', undefined, undefined, error);
                    throw error;
                }
            },
            async wrapStream({ doStream, params }) {
                const trace = await startGeneration(model, feature, true, identity, params);
                try {
                    const result = await doStream();
                    if (!trace) return result;
                    const { end, record } = trace;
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
                                record(value);
                                if (value.type === 'finish') end(value.finishReason.unified === 'error' ? 'error' : 'success', value.usage, value.finishReason.unified);
                                if (value.type === 'error') end('error', undefined, undefined, value.error);
                                controller.enqueue(value);
                            } catch (error) {
                                end('error', undefined, undefined, error);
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
                    trace?.end('error', undefined, undefined, error);
                    throw error;
                }
            },
        },
    });
}
