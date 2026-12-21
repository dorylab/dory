import type { OrganizationAiProviderType } from '@dory/database/postgres/impl/organization-ai-providers';

export type AiProviderModelOption = {
    value: string;
    label: string;
    fast?: boolean;
};

export type AiProviderOption = {
    value: OrganizationAiProviderType;
    label: string;
    iconSrc: string;
};

export const AI_PROVIDER_DEFAULT_BASE_URLS: Partial<Record<OrganizationAiProviderType, string>> = {
    openai: 'https://api.openai.com/v1',
    cohere: 'https://api.cohere.com/v2',
    jina: 'https://api.jina.ai/v1',
    anthropic: 'https://api.anthropic.com/v1',
    google: 'https://generativelanguage.googleapis.com/v1beta',
    qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    kimi: 'https://api.moonshot.cn/v1',
    glm: 'https://open.bigmodel.cn/api/paas/v4',
    minimax: 'https://api.minimax.cn/v1',
    xai: 'https://api.x.ai/v1',
    meta: 'https://api.meta.ai/v1',
    'azure-openai': '',
    openrouter: 'https://openrouter.ai/api/v1',
};

export const LOCAL_AI_AGENT_PROVIDERS = ['codex-agent', 'claude-code-agent'] as const satisfies OrganizationAiProviderType[];
export type LocalAiAgentProvider = (typeof LOCAL_AI_AGENT_PROVIDERS)[number];

export const AI_PROVIDER_ICON_SRCS: Partial<Record<OrganizationAiProviderType, string>> = {
    openai: '/images/logos/ai-providers/openai.svg',
    anthropic: '/images/logos/ai-providers/anthropic.svg',
    'azure-openai': '/images/logos/ai-providers/azure-openai.svg',
    openrouter: '/images/logos/ai-providers/openrouter.svg',
    google: '/images/logos/ai-providers/google.svg',
    qwen: '/images/logos/ai-providers/qwen.svg',
    kimi: '/images/logos/ai-providers/kimi.svg',
    glm: '/images/logos/ai-providers/glm.svg',
    minimax: '/images/logos/ai-providers/minimax.svg',
    xai: '/images/logos/ai-providers/xai.svg',
    meta: '/images/logos/ai-providers/meta.svg',
    'openai-compatible': '/images/logos/ai-providers/openai-compatible.svg',
    'codex-agent': '/images/logos/ai-providers/codex-agent.svg',
    'claude-code-agent': '/images/logos/ai-providers/claude-code-agent.svg',
    cloudflare: '/images/logos/ai-providers/cloudflare.svg',
    'cloudflare-gateway': '/images/logos/ai-providers/cloudflare-gateway.svg',
};

export const AI_PROVIDER_OPTIONS: AiProviderOption[] = [
    { value: 'openai', label: 'OpenAI', iconSrc: AI_PROVIDER_ICON_SRCS.openai! },
    { value: 'cohere', label: 'Cohere', iconSrc: AI_PROVIDER_ICON_SRCS['openai-compatible']! },
    { value: 'jina', label: 'Jina AI', iconSrc: AI_PROVIDER_ICON_SRCS['openai-compatible']! },
    { value: 'anthropic', label: 'Anthropic', iconSrc: AI_PROVIDER_ICON_SRCS.anthropic! },
    { value: 'azure-openai', label: 'Azure OpenAI', iconSrc: AI_PROVIDER_ICON_SRCS['azure-openai']! },
    { value: 'openrouter', label: 'OpenRouter', iconSrc: AI_PROVIDER_ICON_SRCS.openrouter! },
    { value: 'google', label: 'Google Gemini', iconSrc: AI_PROVIDER_ICON_SRCS.google! },
    { value: 'qwen', label: 'Qwen', iconSrc: AI_PROVIDER_ICON_SRCS.qwen! },
    { value: 'kimi', label: 'Kimi', iconSrc: AI_PROVIDER_ICON_SRCS.kimi! },
    { value: 'glm', label: 'GLM', iconSrc: AI_PROVIDER_ICON_SRCS.glm! },
    { value: 'minimax', label: 'MiniMax', iconSrc: AI_PROVIDER_ICON_SRCS.minimax! },
    { value: 'xai', label: 'xAI', iconSrc: AI_PROVIDER_ICON_SRCS.xai! },
    { value: 'meta', label: 'Meta', iconSrc: AI_PROVIDER_ICON_SRCS.meta! },
    { value: 'openai-compatible', label: 'OpenAI Compatible', iconSrc: AI_PROVIDER_ICON_SRCS['openai-compatible']! },
    { value: 'codex-agent', label: 'Codex Agent', iconSrc: AI_PROVIDER_ICON_SRCS['codex-agent']! },
    { value: 'claude-code-agent', label: 'Claude Code', iconSrc: AI_PROVIDER_ICON_SRCS['claude-code-agent']! },
];

export const AI_PROVIDER_MODEL_OPTIONS: Partial<Record<OrganizationAiProviderType, AiProviderModelOption[]>> = {
    openai: [
        { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
        { value: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
        { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
        { value: 'gpt-6-luna', label: 'GPT-6 Luna', fast: true },
    ],
    anthropic: [
        { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
        { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
        { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', fast: true },
        { value: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
    ],
    google: [
        { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
        { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
        { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', fast: true },
    ],
    qwen: [
        { value: 'qwen3.7-plus', label: 'Qwen3.7 Plus' },
        { value: 'qwen4-max', label: 'Qwen4 Max' },
        { value: 'qwen3.8-flash', label: 'Qwen3.8 Flash', fast: true },
    ],
    kimi: [
        { value: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
        { value: 'kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed', fast: true },
    ],
    glm: [
        { value: 'glm-5.4', label: 'GLM-5.4' },
        { value: 'glm-5.3-flash', label: 'GLM-5.3 Flash', fast: true },
        { value: 'glm-5.3-flashx', label: 'GLM-5.3 FlashX' },
    ],
    minimax: [
        { value: 'MiniMax-M4', label: 'MiniMax M4' },
        { value: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash', fast: true },
    ],
    xai: [{ value: 'grok-4.7', label: 'Grok 4.7' }],
    meta: [
        { value: 'muse-spark-1.3', label: 'Muse Spark 1.3' },
        { value: 'muse-wonder-1.0', label: 'Muse Wonder 1.0' },
        { value: 'muse-ember-1.0', label: 'Muse Ember 1.0', fast: true },
    ],
    'azure-openai': [],
    openrouter: [],
    'openai-compatible': [
        { value: 'deepseek-flash', label: 'DeepSeek Flash' },
        { value: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
    ],
    'codex-agent': [{ value: 'default', label: 'Default' }],
    'claude-code-agent': [{ value: 'default', label: 'Default' }],
};

export function getAiProviderModelOptions(provider: OrganizationAiProviderType): AiProviderModelOption[] {
    return AI_PROVIDER_MODEL_OPTIONS[provider] ?? [];
}

export function getDefaultAiProviderModel(provider: OrganizationAiProviderType): string {
    if (isLocalAiAgentProvider(provider)) return 'default';
    if (isAiProviderModelManual(provider)) return '';
    return getAiProviderModelOptions(provider)[0]?.value ?? '';
}

// Gateways and local agents accept deployment-specific IDs. Keep their server
// fallbacks separate from the empty input shown for a new manual configuration.
const CLOUDFLARE_DEFAULT_MODEL = 'openai/gpt-6.2-sol';
const MANUAL_RUNTIME_DEFAULTS: Record<string, string> = {
    'azure-openai': 'gpt-4o-mini',
    openrouter: 'openai/gpt-4o-mini',
    'openai-compatible': 'gpt-4o-mini',
    cloudflare: CLOUDFLARE_DEFAULT_MODEL,
    'cloudflare-gateway': CLOUDFLARE_DEFAULT_MODEL,
};

export function getRuntimeAiProviderModel(provider: string, variant: 'default' | 'fast' = 'default'): string {
    const options = getAiProviderModelOptions(provider as OrganizationAiProviderType);
    const model = variant === 'fast' ? options.find(option => option.fast) : undefined;
    return MANUAL_RUNTIME_DEFAULTS[provider] ?? model?.value ?? options[0]?.value ?? getDefaultAiProviderModel('openai');
}

export function getDefaultAiProviderBaseUrl(provider: OrganizationAiProviderType): string {
    return AI_PROVIDER_DEFAULT_BASE_URLS[provider] ?? '';
}

export function getAiProviderIconSrc(provider?: string | null): string | null {
    const normalizedProvider = provider?.trim().toLowerCase();
    if (!normalizedProvider) return null;
    return AI_PROVIDER_ICON_SRCS[normalizedProvider as OrganizationAiProviderType] ?? null;
}

export function isAiProviderAvailable(provider: string): provider is OrganizationAiProviderType {
    return AI_PROVIDER_OPTIONS.some(option => option.value === provider);
}

export function isAiProviderModelManual(provider: OrganizationAiProviderType): boolean {
    return provider === 'azure-openai' || provider === 'openrouter' || provider === 'openai-compatible' || isLocalAiAgentProvider(provider);
}

export function isAiProviderModelAllowed(provider: OrganizationAiProviderType, model: string, saved?: { provider: string; model: string } | null): boolean {
    const normalizedModel = model.trim();
    if (saved?.provider === provider && saved.model === normalizedModel && normalizedModel.length > 0) return true;
    if (isAiProviderModelManual(provider)) return normalizedModel.length > 0;
    return getAiProviderModelOptions(provider).some(option => option.value === normalizedModel);
}

export function isAiProviderApiKeyRequired(provider: OrganizationAiProviderType): boolean {
    return provider !== 'openai-compatible' && !isLocalAiAgentProvider(provider);
}

export function isAiProviderBaseUrlRequired(provider: OrganizationAiProviderType): boolean {
    return provider === 'azure-openai' || provider === 'openrouter' || provider === 'openai-compatible';
}

export function isLocalAiAgentProvider(provider: OrganizationAiProviderType | string | null | undefined): provider is LocalAiAgentProvider {
    return LOCAL_AI_AGENT_PROVIDERS.includes(provider as LocalAiAgentProvider);
}

export function isRetrievalOnlyProvider(provider: string) {
    return provider === 'cohere' || provider === 'jina';
}

export function retrievalProtocols(provider: string): Array<'openai' | 'cohere' | 'jina'> {
    if (provider === 'cohere' || provider === 'jina') return [provider];
    if (provider === 'openai-compatible') return ['openai', 'cohere', 'jina'];
    if (['openai', 'openrouter', 'qwen'].includes(provider)) return ['openai'];
    return [];
}
