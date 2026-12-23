import { getAnthropicLanguageModelEntry } from '@ai-sdk/anthropic/internal';
import { getGoogleLanguageModelEntry } from '@ai-sdk/google/internal';
import { openaiModelCatalog } from '@ai-sdk/openai/internal';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkReasoningEffort } from '@dory/shared/types/chat';

const levels: WorkReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// Keep SDK catalog access server-side. Never infer support from editable display names.
export function workReasoningLevels(provider: string | null, model: string): WorkReasoningEffort[] {
    let efforts: readonly string[] | undefined;
    if (provider === 'xai') {
        if (model === 'grok-4.3') return ['none', 'low', 'medium'];
        if (model === 'grok-4.5') return ['low', 'medium', 'high'];
        if (model === 'grok-4.6' || model === 'grok-4.7') return ['low', 'medium', 'high', 'xhigh'];
    } else if (provider === 'google') {
        efforts = getGoogleLanguageModelEntry(model).capabilities.language.reasoning.efforts;
    } else if (provider === 'anthropic') {
        efforts = getAnthropicLanguageModelEntry(model).capabilities.language.reasoning.efforts;
    } else if (provider && ['openai', 'openai-compatible', 'azure-openai', 'openrouter', 'cloudflare', 'cloudflare-gateway'].includes(provider)) {
        const id = model.replace(/^openai\//, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
        if (id === 'gpt-6.3-astra') return ['low', 'medium', 'high', 'xhigh', 'max'];
        if (['o3', 'o3-mini', 'o4-mini'].includes(id)) return ['low', 'medium', 'high'];
        if (Object.hasOwn(openaiModelCatalog, id)) {
            const entry = openaiModelCatalog[id as keyof typeof openaiModelCatalog].capabilities;
            if (entry.language && 'reasoning' in entry.language) efforts = entry.language.reasoning.efforts;
        }
    }
    const supported = levels.filter(level => efforts?.includes(level));
    return supported.length > 1 ? supported : [];
}

export function validateWorkEffort(value: unknown, supported: readonly WorkReasoningEffort[] = []) {
    if (value == null) return undefined;
    const level = supported.find(item => item === value);
    if (!level) throw new DatabaseError('Unsupported reasoning effort for this model.', 400);
    return level;
}
