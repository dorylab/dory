import { createOpenAI } from '@ai-sdk/openai';
import { needsOpenAIResponses, normalizeOpenAIBaseURL } from '../openai-responses';

export type OpenAIProviderOptions = {
    apiKey?: string;
    baseURL?: string;
    organization?: string;
    project?: string;
};

export function createOpenAIProvider(options: OpenAIProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.DORY_AI_API_KEY;
    if (!apiKey) {
        throw new Error('DORY_AI_API_KEY is required');
    }

    const rawBaseURL = options.baseURL ?? process.env.DORY_AI_URL;
    const baseURL = rawBaseURL ? normalizeOpenAIBaseURL(rawBaseURL) : undefined;

    const organization = options.organization;
    const project = options.project;

    const provider = createOpenAI({
        apiKey,
        baseURL,
        organization,
        project,
    });

    return {
        chatModel: (modelName: string) => (needsOpenAIResponses(modelName) ? provider.responses(modelName) : provider.chat(modelName)),
    };
}
