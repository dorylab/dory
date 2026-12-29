import 'server-only';

import { UnsupportedFunctionalityError } from '@ai-sdk/provider';
import { generateText as generateProviderText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel } from 'ai';
import type { z } from 'zod';
import { InvalidModelJsonError, parseJsonFromModelText } from './core/clean-json';
import { generateText } from './gateway';
import { guestCallOptions, isGuestModel } from './guest-model';
import { mentionsResponseFormat, modelErrorDetails, modelErrorKind } from './model-errors';

export type StructuredJsonOptions = {
    model: LanguageModel;
    prompt: string;
    instructions?: string;
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    abortSignal?: AbortSignal;
    headers?: Record<string, string | undefined>;
    context?: Parameters<typeof generateText>[0]['context'];
    captureContent?: boolean;
    formatRetries?: number;
    timeoutMs?: number;
    strictText?: boolean;
};

function rejectsResponseFormat(error: unknown) {
    if (UnsupportedFunctionalityError.isInstance(error)) return mentionsResponseFormat(error.functionality + ' ' + error.message);
    const { message, code } = modelErrorDetails(error);
    return modelErrorKind(error) === 'invalid-request' && mentionsResponseFormat([message, code].join(' '));
}

function validateText<T extends z.ZodType>(schema: T, text: string, strict: boolean): z.output<T> {
    try {
        const value = strict ? JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) : parseJsonFromModelText(text);
        return schema.parse(value);
    } catch {
        throw new InvalidModelJsonError();
    }
}

// Pure, single-step requests only. Never replay tools, writes or a completed stream.
// Omitting context is reserved for Desktop's local models and prepaid Guest calls.
export async function generateStructuredJson<T extends z.ZodType>(options: StructuredJsonOptions & { schema: T }): Promise<z.output<T>> {
    const { schema, context, captureContent, formatRetries = 0, timeoutMs = 90_000, strictText = false, ...call } = options;
    const guest = isGuestModel(call.model);
    const localAgent = typeof call.model !== 'string' && ['codex-agent', 'claude-code-agent'].includes(call.model.provider);
    const deadline = AbortSignal.timeout(timeoutMs);
    const abortSignal = call.abortSignal ? AbortSignal.any([call.abortSignal, deadline]) : deadline;
    let structured = !guest && !localAgent;

    for (let attempt = 0; ; attempt++) {
        abortSignal.throwIfAborted();
        try {
            const request = {
                ...call,
                abortSignal,
                output: structured ? Output.object({ schema }) : undefined,
                ...(guest ? guestCallOptions : attempt ? { maxRetries: 0 } : {}),
            };
            const result = context ? await generateText({ ...request, context, captureContent }) : await generateProviderText(request);
            abortSignal.throwIfAborted();
            if (result.finishReason === 'length') throw new InvalidModelJsonError(true);
            if (result.finishReason !== 'stop') throw new Error('The model stopped before completing its response.');
            // The gateway erases the SDK's output type. Output.object has already parsed and transformed this value.
            return structured ? (result.output as z.output<T>) : validateText(schema, result.text, strictText);
        } catch (error) {
            abortSignal.throwIfAborted();
            if (structured && !attempt && rejectsResponseFormat(error)) {
                structured = false;
                continue;
            }

            let invalid: InvalidModelJsonError;
            if (NoObjectGeneratedError.isInstance(error)) {
                if (error.finishReason === 'length') throw new InvalidModelJsonError(true);
                if (error.finishReason !== 'stop') throw new Error('The model stopped before completing its response.');
                // Some adapters ignore responseFormat and return Markdown. Validate the existing answer before another call.
                try {
                    return validateText(schema, error.text ?? '', strictText);
                } catch {
                    invalid = new InvalidModelJsonError();
                }
            } else if (NoOutputGeneratedError.isInstance(error) || error instanceof InvalidModelJsonError) {
                invalid = error instanceof InvalidModelJsonError ? error : new InvalidModelJsonError();
            } else {
                throw error;
            }
            if (guest || localAgent || attempt || formatRetries < 1 || invalid.truncated) throw invalid;
            call.instructions = [call.instructions, 'Return a single valid JSON object matching the requested schema. Do not include Markdown or commentary.']
                .filter(Boolean)
                .join('\n');
        }
    }
}
