import { createXai } from '@ai-sdk/xai';
import { createOpenAICompatibleProvider } from './openai-compatible';

export type XaiProviderOptions = {
    apiKey?: string;
    baseURL?: string;
};

export function createXaiProvider(options: XaiProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.DORY_AI_API_KEY;
    if (!apiKey) {
        throw new Error('DORY_AI_API_KEY is required');
    }

    const baseURL = (options.baseURL ?? process.env.DORY_AI_URL)?.trim().replace(/\/+$/, '');
    if (baseURL && baseURL !== 'https://api.x.ai/v1') {
        return createOpenAICompatibleProvider({ apiKey, baseURL, name: 'xai' });
    }

    const provider = createXai({ apiKey });
    return { chatModel: (modelName: string) => provider.responses(modelName) };
}
