import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { getDefaultAiProviderBaseUrl } from '@dory/ee/ai/provider-options';

type HostedProvider = 'kimi' | 'glm' | 'minimax';

export function createHostedCompatibleProvider(provider: HostedProvider, options?: { apiKey?: string | null; baseURL?: string | null }) {
    // Organization configs use their own key and endpoint. Environment overrides
    // belong to the separately configured global provider.
    const apiKey = options ? options.apiKey : process.env.DORY_AI_API_KEY;
    if (!apiKey) throw new Error('DORY_AI_API_KEY is required');
    const url = (options ? options.baseURL : process.env.DORY_AI_URL) || getDefaultAiProviderBaseUrl(provider);

    return createOpenAICompatible({
        name: provider,
        apiKey,
        baseURL: url
            .trim()
            .replace(/\/+$/, '')
            .replace(/\/chat\/completions$/i, ''),
        includeUsage: true,
        transformRequestBody: body => {
            // These reasoning models either fix or ignore sampling parameters.
            const request = { ...body };
            delete request.temperature;
            delete request.top_p;
            delete request.presence_penalty;
            delete request.frequency_penalty;
            if (provider === 'glm' && request.stream && request.tools) request.tool_stream = true;
            if (provider === 'minimax') request.reasoning_split = true;
            return request;
        },
    });
}
