import type { GuestAuthorization } from '../desktop-guest-store';
import 'server-only';

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamPart, LanguageModelV4StreamResult } from '@ai-sdk/provider';
import { cloudRequestSignal } from '../execution/cloud-route-proxy';
import { guestToolPreview } from '../guest-tool-preview';
import { modelErrorDetails } from '../model-errors';
import { cloudflareProxyOptions } from '../model/cloudflare-compat';
import type { ModelRole } from '@/lib/ai/model/types';

type DoryCloudProxyLanguageModelOptions = {
    baseUrl: string;
    guestAuth?: GuestAuthorization;
    consentSignal?: AbortSignal;
    headers?: HeadersInit;
    model?: string | null;
    role?: ModelRole;
    traceSessionId?: string | null;
    workModelConfigId?: string;
};

function headersToObject(headers: Headers): Record<string, string> {
    const result: Record<string, string> = {};
    headers.forEach((value, key) => {
        result[key] = value;
    });
    return result;
}

function withoutAbortSignal(options: LanguageModelV4CallOptions): Omit<LanguageModelV4CallOptions, 'abortSignal'> {
    const { abortSignal: _abortSignal, ...rest } = options;
    return rest;
}

function cloudError(value: unknown) {
    const details = modelErrorDetails(value);
    return Object.assign(new Error(details.message), details);
}

function parsePart(data: string): LanguageModelV4StreamPart {
    const part = JSON.parse(data) as LanguageModelV4StreamPart;
    return part.type === 'error' ? { ...part, error: cloudError(part.error) } : part;
}

function parseSseJsonStream(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let buffer = '';

    return stream.pipeThrough(
        new TransformStream<Uint8Array, LanguageModelV4StreamPart>({
            transform(chunk, controller) {
                buffer += decoder.decode(chunk, { stream: true });

                while (true) {
                    const index = buffer.indexOf('\n\n');
                    if (index === -1) break;

                    const event = buffer.slice(0, index);
                    buffer = buffer.slice(index + 2);

                    for (const line of event.split('\n')) {
                        if (!line.startsWith('data:')) continue;
                        const data = line.slice(5).trim();
                        if (!data || data === '[DONE]') continue;
                        controller.enqueue(parsePart(data));
                    }
                }
            },
            flush(controller) {
                buffer += decoder.decode();
                const dataLines = buffer
                    .split('\n')
                    .filter(line => line.startsWith('data:'))
                    .map(line => line.slice(5).trim())
                    .filter(data => data && data !== '[DONE]');

                for (const data of dataLines) {
                    controller.enqueue(parsePart(data));
                }
            },
        }),
    );
}

async function assertOk(response: Response) {
    if (response.ok) return;

    const text = await response.text().catch(() => '');
    throw cloudError({
        message: text || `Cloud model request failed with ${response.status}`,
        responseBody: text,
        statusCode: response.status,
        code: response.headers.get('x-dory-model-error-code'),
        responseHeaders: response.headers,
    });
}

export function createDoryCloudProxyLanguageModel(options: DoryCloudProxyLanguageModelOptions): LanguageModelV4 {
    const streamUrl = new URL('/api/ai/model/stream', options.baseUrl).toString();
    const generateUrl = new URL('/api/ai/model/generate', options.baseUrl).toString();

    async function post(path: string, callOptions: LanguageModelV4CallOptions, signal?: AbortSignal) {
        if (options.guestAuth) {
            const { headers: _headers, providerOptions: _provider, includeRawChunks: _raw, ...safe } = withoutAbortSignal(callOptions);
            const input = { ...safe, prompt: guestToolPreview(safe.prompt) };
            return options.guestAuth.post(new URL(path), JSON.stringify({ role: options.role, traceSessionId: options.traceSessionId, callOptions: input }), signal);
        }
        const headers = new Headers(options.headers);
        headers.set('content-type', 'application/json');

        const forwarded = withoutAbortSignal(callOptions);
        return fetch(path, {
            method: 'POST',
            redirect: 'error',
            headers,
            body: JSON.stringify({
                model: options.model ?? null,
                workModelConfigId: options.workModelConfigId,
                role: options.role ?? null,
                traceSessionId: options.traceSessionId,
                callOptions:
                    (options.workModelConfigId === 'system/cloudflare' || options.workModelConfigId === 'system/cloudflare-gateway') && options.model
                        ? cloudflareProxyOptions(options.model, forwarded)
                        : forwarded,
            }),
            signal: cloudRequestSignal(options.consentSignal, signal),
        });
    }

    return {
        specificationVersion: 'v4',
        provider: 'dory-cloud',
        modelId: options.model ?? 'cloud-chat',
        supportedUrls: {},
        async doGenerate(callOptions): Promise<LanguageModelV4GenerateResult> {
            const response = await post(generateUrl, callOptions, callOptions.abortSignal);
            await assertOk(response);
            return (await response.json()) as LanguageModelV4GenerateResult;
        },
        async doStream(callOptions): Promise<LanguageModelV4StreamResult> {
            const response = await post(streamUrl, callOptions, callOptions.abortSignal);
            await assertOk(response);

            if (!response.body) throw new Error('Empty cloud model stream.');
            return {
                stream: parseSseJsonStream(response.body),
                response: {
                    headers: headersToObject(response.headers),
                },
            };
        },
    };
}
