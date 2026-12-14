import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { isOpenAIReasoningModel, normalizeReasoningRequest } from './openai-responses';

function requiresTextContent(model: string) {
    return model.startsWith('workers-ai/@cf/') || model === 'minimax/m3.1-flash';
}

// AI SDK emits null for assistant turns containing only tool calls. Some Workers AI
// schemas require a string even when the turn contains no visible text.
export function normalizeGatewayBody(body: Record<string, unknown>) {
    const request = normalizeReasoningRequest(body);
    const model = typeof body.model === 'string' ? body.model.replace(/^workers-ai\/(?!@cf\/)/, '') : '';
    if (!requiresTextContent(model)) return request;
    const normalized = { ...request };
    if (Array.isArray(body.messages)) {
        normalized.messages = body.messages.map(message =>
            message.role === 'assistant' && message.content == null && message.tool_calls?.length ? { ...message, content: '' } : message,
        );
    }
    if (model === 'minimax/m3.1-flash' && Array.isArray(body.tools)) {
        normalized.tools = body.tools.map(tool => {
            if (tool.type !== 'function') return tool;
            const { name, parameters, description } = tool.function;
            return { type: 'function', function: { name, parameters, description: description || name } };
        });
    }
    return normalized;
}

// Older cloud deployments still use the unmodified Unified adapter.
export function cloudflareProxyOptions(model: string, options: Omit<LanguageModelV4CallOptions, 'abortSignal'>) {
    const forwarded = { ...options };
    if (isOpenAIReasoningModel(model)) {
        delete forwarded.temperature;
        delete forwarded.topP;
        delete forwarded.presencePenalty;
        delete forwarded.frequencyPenalty;
        if (forwarded.maxOutputTokens != null) {
            forwarded.providerOptions = {
                ...options.providerOptions,
                Unified: { ...options.providerOptions?.Unified, max_completion_tokens: forwarded.maxOutputTokens },
            };
            delete forwarded.maxOutputTokens;
        }
    }
    if (requiresTextContent(model)) {
        forwarded.prompt = options.prompt.map(message => {
            if (message.role !== 'assistant' || !message.content.some(part => part.type === 'tool-call') || message.content.some(part => part.type === 'text' && part.text))
                return message;
            const metadata = message.providerOptions;
            return { ...message, providerOptions: { ...metadata, openaiCompatible: { ...metadata?.openaiCompatible, content: '' } } };
        });
    }
    if (model === 'minimax/m3.1-flash') {
        forwarded.tools = options.tools?.map(tool => (tool.type === 'function' ? { ...tool, description: tool.description || tool.name, strict: undefined } : tool));
    }
    return forwarded;
}
