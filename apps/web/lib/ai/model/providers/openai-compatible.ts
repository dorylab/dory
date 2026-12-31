import { createOpenAI } from '@ai-sdk/openai';
import { needsOpenAIResponses, normalizeOpenAIBaseURL, normalizeReasoningRequest } from '../openai-responses';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

export type OpenAICompatibleProviderOptions = {
    apiKey?: string | null;
    baseURL?: string | null;
    name?: string;
};

export function createOpenAICompatibleProvider(options: OpenAICompatibleProviderOptions = {}) {
    const apiKey = options.apiKey === undefined ? process.env.DORY_AI_API_KEY : options.apiKey;

    const rawBaseURL = options.baseURL === undefined ? process.env.DORY_AI_URL : options.baseURL;
    if (!rawBaseURL) {
        throw new Error('DORY_AI_URL is required');
    }
    const baseURL = normalizeOpenAIBaseURL(rawBaseURL);

    const provider = createOpenAICompatible({
        apiKey: apiKey || 'not-needed',
        baseURL,
        name: options.name ?? 'openai-compatible',
        includeUsage: true,
        supportsStructuredOutputs: true,
        transformRequestBody: normalizeReasoningRequest,
    });

    return {
        chatModel: (modelName: string) => {
            if (!needsOpenAIResponses(modelName)) return provider.chatModel(modelName);
            // Compatible gateways (including OpenRouter) expect the original, possibly qualified ID.
            return createOpenAI({ apiKey: apiKey || 'not-needed', baseURL }).responses(modelName);
        },
    };
}
