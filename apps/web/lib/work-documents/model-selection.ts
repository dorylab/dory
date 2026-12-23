import type { WorkReasoningEffort } from '@dory/shared/types/chat';
export type WorkProviderModel = { id: string; label: string; family?: string; api?: 'catalog'; supportsTools?: false; unavailable?: true };
export type WorkProviderCatalog = {
    configId: string;
    provider: string;
    label: string;
    baseModel: string;
    catalogMode?: 'automatic' | 'custom';
    models: WorkProviderModel[]; // The first model is the Work default for this configuration.
};

export function workSelectionKey(configId: string | null, modelId?: string | null) {
    return configId && modelId ? JSON.stringify([configId, modelId]) : configId;
}

export function workSelectionFields(key: string | null) {
    if (key?.startsWith('[')) {
        const [workModelConfigId, workModelId] = JSON.parse(key) as [string, string];
        return { workModelConfigId, workModelId };
    }
    return { workModelConfigId: key, workModelId: null };
}

export type WorkModelCatalog = {
    aiModelOptions: {
        reasoningLevels?: WorkReasoningEffort[];
        id: string;
        label: string;
        modelId?: string;
        providerLabel?: string;
        family?: string;
        baseModel?: string;
        supportsTools?: false;
        unavailable?: true;
    }[];
    defaultModelLabel: string | null;
    defaultModelKey?: string | null;
    userId: string;
    organizationId: string;
};

export const WORK_MODEL_UNAVAILABLE = 'WORK_MODEL_UNAVAILABLE';
export const GUEST_WORK_CONFIG_ID = 'system/dory-guest';
