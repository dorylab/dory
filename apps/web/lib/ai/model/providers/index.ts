import { APICallError, type LanguageModelV4, type LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { wrapLanguageModel } from 'ai';
import { modelCallError, modelErrorKind } from '../../model-errors';
import { getDefaultAiProviderBaseUrl, isAiProviderModelAllowed } from '@dory/ee/ai/provider-options';
import { createAnthropicProvider } from './anthropic';
import { createQwenProvider } from './qwen';
import { createHostedCompatibleProvider } from './hosted-compatible';
import { createGoogleProvider } from './google';
import { createMetaProvider } from './meta';
import { createOpenAICompatibleProvider } from './openai-compatible';
import { createOpenAIProvider } from './openai';
import { createXaiProvider } from './xai';
import { createCloudflareGatewayProvider } from './cloudflare';
import { createLocalAgentProvider } from './local-agent';

type ChatProvider = {
    chatModel: (modelName: string) => LanguageModelV4;
};

type ProviderFactoryOptions = {
    apiKey?: string | null;
    baseURL?: string | null;
    name?: string;
    organizationId?: string | null;
};

function withRequiredKeyOptions(options?: ProviderFactoryOptions) {
    return {
        ...options,
        apiKey: options?.apiKey ?? undefined,
        baseURL: options?.baseURL ?? undefined,
    };
}

const providerFactories: Record<string, (options?: ProviderFactoryOptions) => ChatProvider> = {
    qwen: options => createQwenProvider(withRequiredKeyOptions(options)),
    kimi: options => createHostedCompatibleProvider('kimi', options),
    glm: options => createHostedCompatibleProvider('glm', options),
    minimax: options => createHostedCompatibleProvider('minimax', options),
    openai: options => createOpenAIProvider(withRequiredKeyOptions(options)),
    anthropic: options => createAnthropicProvider(withRequiredKeyOptions(options)),
    google: options => createGoogleProvider(withRequiredKeyOptions(options)),
    xai: options => createXaiProvider(withRequiredKeyOptions(options)),
    meta: options => createMetaProvider(withRequiredKeyOptions(options)),
    'azure-openai': options => createOpenAICompatibleProvider(withRequiredKeyOptions(options)),
    openrouter: options => createOpenAICompatibleProvider(withRequiredKeyOptions(options)),
    'openai-compatible': options => createOpenAICompatibleProvider(options),
    'codex-agent': options => createLocalAgentProvider({ providerKey: 'codex-agent', target: options?.baseURL, organizationId: options?.organizationId }),
    'claude-code-agent': options => createLocalAgentProvider({ providerKey: 'claude-code-agent', target: options?.baseURL, organizationId: options?.organizationId }),
    cloudflare: options => createCloudflareGatewayProvider(withRequiredKeyOptions(options)),
    'cloudflare-gateway': options => createCloudflareGatewayProvider(withRequiredKeyOptions(options)),
};

// SDK adapters normally mark every 429 retryable, including hard billing limits.
function classifyProviderError(error: unknown) {
    if (!APICallError.isInstance(error) || !error.isRetryable) return error;
    const kind = modelErrorKind(error);
    return kind && kind !== 'rate-limit' ? modelCallError(error, 'provider', false) : error;
}

function withRetryPolicy(model: LanguageModelV4) {
    return wrapLanguageModel({
        model,
        middleware: {
            specificationVersion: 'v4',
            async wrapGenerate({ doGenerate }) {
                try {
                    return await doGenerate();
                } catch (error) {
                    throw classifyProviderError(error);
                }
            },
            async wrapStream({ doStream }) {
                try {
                    const result = await doStream();
                    const stream = result.stream.pipeThrough(
                        new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
                            transform(part, controller) {
                                controller.enqueue(part.type === 'error' ? { ...part, error: classifyProviderError(part.error) } : part);
                            },
                        }),
                    );
                    return { ...result, stream };
                } catch (error) {
                    throw classifyProviderError(error);
                }
            },
        },
    });
}

const providerCache = new Map<string, ChatProvider>();

function getProvider(providerKey: string): ChatProvider {
    const normalized = providerKey.toLowerCase();
    const cached = providerCache.get(normalized);
    if (cached) return cached;

    const factory = providerFactories[normalized];
    if (!factory) {
        throw new Error(`Unknown AI provider: ${providerKey}`);
    }

    const provider = factory();
    providerCache.set(normalized, provider);
    return provider;
}

function resolveProviderAndModel(modelName: string) {
    const trimmed = modelName.trim();
    const slash = trimmed.indexOf('/');
    const prefix = trimmed.slice(0, slash).toLowerCase();
    const rest = slash < 0 ? '' : trimmed.slice(slash + 1);
    const envProvider = (process.env.DORY_AI_PROVIDER ?? 'openai').trim().toLowerCase();
    const isGateway = envProvider === 'openrouter' || envProvider === 'openai-compatible';
    const isCloudflare = envProvider === 'cloudflare' || envProvider === 'cloudflare-gateway';

    if (rest && providerFactories[prefix]) {
        // Gateways route qualified upstream IDs such as "kimi/kimi-k3.1-pro".
        if ((isGateway && prefix !== envProvider) || (isCloudflare && prefix !== 'cloudflare' && prefix !== 'cloudflare-gateway')) {
            return { providerKey: envProvider, model: trimmed };
        }
        return { providerKey: prefix, model: rest };
    }

    return {
        providerKey: envProvider,
        model: trimmed || process.env.DORY_AI_MODEL || trimmed,
    };
}

/**
 * Create chatModel in one place
 */
export function getDeploymentChatModel(provider: string, modelId: string) {
    return withRetryPolicy(getProvider(provider).chatModel(modelId));
}

export function getChatModel(modelName: string) {
    const { providerKey, model } = resolveProviderAndModel(modelName);
    const provider = getProvider(providerKey);
    return withRetryPolicy(provider.chatModel(model));
}

export function getChatModelForProviderConfig(options: {
    providerKey: string;
    modelName: string;
    apiKey?: string | null;
    baseURL?: string | null;
    organizationId?: string | null;
}) {
    const providerKey = options.providerKey.trim().toLowerCase();
    const factory = providerFactories[providerKey];
    if (!factory) {
        throw new Error(`Unknown AI provider: ${options.providerKey}`);
    }

    const trimmedModel = options.modelName.trim();
    const prefix = providerKey + '/';
    const model = trimmedModel.toLowerCase().startsWith(prefix) && trimmedModel.length > prefix.length ? trimmedModel.slice(prefix.length) : trimmedModel;
    const provider = factory({
        apiKey: options.apiKey,
        baseURL: options.baseURL || (providerKey === 'meta' && isAiProviderModelAllowed('meta', model) ? getDefaultAiProviderBaseUrl('meta') : options.baseURL),
        name: providerKey,
        organizationId: options.organizationId,
    });

    return withRetryPolicy(provider.chatModel(model));
}
