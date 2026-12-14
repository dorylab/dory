import { getRuntimeAiProviderModel } from '@dory/ee/ai/provider-options';
import type { ModelRole } from '../types';
import { createModelPresets } from './shared';

function getProviderKey(providerKey?: string) {
    return (providerKey ?? process.env.DORY_AI_PROVIDER ?? 'openai').trim().toLowerCase();
}

export function getProviderModelPresets(providerKey?: string) {
    const provider = getProviderKey(providerKey);
    const chat = getRuntimeAiProviderModel(provider);
    const fast = getRuntimeAiProviderModel(provider, 'fast');

    return createModelPresets({
        action: fast,
        chat,
        title: fast,
        column_tagging: fast,
        schema_explanation: fast,
        table_summary: chat,
        explain: fast,
        summarize: fast,
        embedding: provider === 'openai' ? 'text-embedding-3-large' : provider === 'qwen' ? 'text-embedding-v1' : '',
    });
}

export function resolveModelName(role: ModelRole, options?: { providerKey?: string; variant?: 'default' | 'fast' }) {
    const envModel = process.env.DORY_AI_MODEL?.trim();
    if (envModel) return envModel;

    const provider = getProviderKey(options?.providerKey);
    if (role !== 'embedding' && options?.variant === 'fast') return getRuntimeAiProviderModel(provider, 'fast');

    const model = getProviderModelPresets(provider)[role].model;
    if (!model) throw new Error(`No ${role} model configured for ${provider}.`);
    return model;
}

export const MODEL_PRESETS = getProviderModelPresets();
