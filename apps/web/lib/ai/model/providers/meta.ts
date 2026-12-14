import { normalizeOpenAIBaseURL } from '../openai-responses';
import { getDefaultAiProviderBaseUrl } from '@dory/ee/ai/provider-options';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

export type MetaProviderOptions = {
    apiKey?: string;
    baseURL?: string;
};

export function createMetaProvider(options: MetaProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.DORY_AI_API_KEY;
    if (!apiKey) {
        throw new Error('DORY_AI_API_KEY is required');
    }

    const baseURL = options.baseURL || process.env.DORY_AI_URL || getDefaultAiProviderBaseUrl('meta');

    const provider = createOpenAICompatible({
        apiKey,
        baseURL: normalizeOpenAIBaseURL(baseURL),
        name: 'meta',
        includeUsage: true,
    });

    return {
        chatModel: (modelName: string) => provider.chatModel(modelName),
    };
}
