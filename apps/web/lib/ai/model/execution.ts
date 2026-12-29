import { isLocalAiBridgeTarget } from '@/lib/server/local-ai/bridge';
import { withHostedAiTracing, type TraceIdentity } from '../langfuse';
import { workReasoningLevels } from './work-reasoning';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { getDBService } from '@dory/database';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { canUseWorkModel, deployedWorkProvider, organizationWorkProvider, resolveWorkModelId } from '@/lib/server/work-model-selection';
import { isCloudflareProvider } from './cloudflare-work-catalog';
import { cloudflareCatalogChatModel } from './providers/cloudflare';
import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';
import { resolveOrganizationAiProviderEntitlementForRequest } from '@/lib/server/organization-ai-providers/entitlement';
import { getProviderModelPresets, MODEL_PRESETS, resolveModelName } from './presets';
import { getChatModel, getChatModelForProviderConfig, getDeploymentChatModel } from './providers';
import { resolveAiExecutionPolicy, type AiExecutionPolicy, type AiExecutionSource } from './execution-policy';
import type { ModelRole } from './types';

type ChatModel = ReturnType<typeof getChatModel>;

export type AiExecutionTarget<R extends ModelRole = ModelRole> = AiExecutionPolicy & {
    model: ChatModel | null;
    cloudWorkConfigId?: string;
    supportsPrivateContext?: boolean;
    reasoningLevels?: ReturnType<typeof workReasoningLevels>;
    preset: (typeof MODEL_PRESETS)[R];
};

export type ResolveAiExecutionTargetOptions = {
    req?: NextRequest;
    traceIdentity?: TraceIdentity;
    organizationId?: string | null;
    db?: DBService | null;
    modelName?: string | null;
    workModelConfigId?: string | null;
    workModelId?: string | null;
    defaultModelName?: string | null;
    useCloudAi?: boolean;
    cloudApiBaseUrl?: string | null;
    allowCloudProxy?: boolean;
    includeModel?: boolean;
    personalAnalysis?: boolean;
    localUser?: boolean;
};

async function resolveDb(options: ResolveAiExecutionTargetOptions): Promise<DBService | null> {
    if (options.db !== undefined) return options.db;
    if (!options.organizationId) return null;
    return getDBService();
}

export async function resolveAiExecutionTargetForOrganization<R extends ModelRole>(role: R, options: ResolveAiExecutionTargetOptions = {}): Promise<AiExecutionTarget<R>> {
    const organizationId = options.organizationId ?? null;
    const db = organizationId ? await resolveDb(options) : null;
    // Background work may have no HTTP session. Resolve its persisted device workspace.
    const localUser =
        options.localUser ??
        Boolean(isDesktopRuntime() && db && organizationId && (await db.organizations.getOrganizationBySlugOrId(organizationId))?.provisioningKind === 'anonymous');
    const explicitSystem = options.workModelConfigId?.startsWith('system/') === true;
    const provider =
        db && organizationId && !explicitSystem
            ? options.workModelConfigId
                ? await db.organizationAiProviders.getResolved(organizationId, options.workModelConfigId)
                : await db.organizationAiProviders.getDefaultResolved(organizationId)
            : null;
    const entitlement =
        db && organizationId && !options.personalAnalysis ? await resolveOrganizationAiProviderEntitlementForRequest(db, organizationId, options.req, localUser) : null;
    if (options.workModelConfigId && !explicitSystem && (!db || !(await canUseWorkModel(db, provider, entitlement?.capability.enabled ?? false)))) {
        throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
    }
    const defaultModel = options.defaultModelName ?? resolveModelName(role);
    const policy = resolveAiExecutionPolicy({
        organizationProvider: provider,
        personalAnalysis: options.personalAnalysis,
        // Only request-backed cloud dispatch checks guest consent in resolveAiExecution.
        // Background jobs and unavailable configured providers must stay local.
        localUser: localUser && !(options.req && options.useCloudAi && options.cloudApiBaseUrl && options.allowCloudProxy && !provider),
        workModelConfigId: explicitSystem ? null : options.workModelConfigId,
        organizationCapability: entitlement?.capability ?? null,
        requestedModel: options.modelName ?? null,
        defaultModel,
        useCloudAi: options.useCloudAi,
        cloudApiBaseUrl: options.cloudApiBaseUrl,
        allowCloudProxy: options.allowCloudProxy,
    });

    let catalogApi = false;
    let deploymentProvider: string | undefined;
    let cloudWorkConfigId: string | undefined;
    if (explicitSystem && (!db || !organizationId)) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
    if (options.workModelConfigId !== undefined && db && organizationId) {
        const system = policy.source === 'global' ? await deployedWorkProvider(db, organizationId, options.req) : null;
        if (explicitSystem && system?.configId !== options.workModelConfigId) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
        if (system) {
            policy.modelName = resolveWorkModelId(system.models, system.baseModel, options.workModelId, !explicitSystem);
            catalogApi = system.models.find(model => model.id === policy.modelName)?.api === 'catalog';
            deploymentProvider = system.provider;
            if (policy.shouldUseCloudProxy) cloudWorkConfigId = system.configId;
        } else if (policy.source === 'organization' && provider) {
            const saved = await db.organizationAiProviders.getWorkModels(organizationId, provider.id, provider.provider);
            const { models } = await organizationWorkProvider(db, organizationId, provider, saved);
            policy.modelName = resolveWorkModelId(models, provider.model, options.workModelId, !options.workModelConfigId);
            catalogApi = models.find(model => model.id === policy.modelName)?.api === 'catalog';
        }
    }

    const presetBase = policy.source === 'organization' && policy.providerKey ? (getProviderModelPresets(policy.providerKey)[role] ?? MODEL_PRESETS[role]) : MODEL_PRESETS[role];
    const preset = { ...presetBase, model: policy.modelName };
    let model: ChatModel | null = null;
    if (options.includeModel !== false && !policy.shouldUseCloudProxy) {
        if (catalogApi) {
            const gatewayOptions = policy.source === 'organization' && provider ? { apiKey: provider.apiKey ?? '', baseURL: provider.baseUrl ?? undefined } : undefined;
            model = cloudflareCatalogChatModel(policy.modelName, gatewayOptions);
        } else if (policy.source === 'organization') {
            model = createOrganizationModel(policy, provider);
        } else {
            model = deploymentProvider ? getDeploymentChatModel(deploymentProvider, policy.modelName) : getChatModel(policy.modelName);
        }
    }

    return {
        ...policy,
        supportsPrivateContext: policy.source !== 'organization' || !isLocalAiBridgeTarget(provider?.baseUrl),
        gateway: deploymentProvider && isCloudflareProvider(deploymentProvider) ? 'cloudflare' : policy.gateway,
        cloudWorkConfigId,
        reasoningLevels: options.workModelConfigId === undefined ? undefined : workReasoningLevels(deploymentProvider ?? policy.providerKey, policy.modelName),
        preset,
        model: model && withHostedAiTracing(model, policy.source, role, options.traceIdentity),
    };
}

function createOrganizationModel(
    policy: Pick<AiExecutionPolicy, 'providerKey' | 'modelName'>,
    provider: Awaited<ReturnType<DBService['organizationAiProviders']['getDefaultResolved']>>,
): ChatModel {
    if (!policy.providerKey || !provider) {
        throw new Error('Organization AI provider is incomplete.');
    }

    return getChatModelForProviderConfig({
        providerKey: policy.providerKey,
        modelName: policy.modelName,
        apiKey: provider.apiKey,
        baseURL: provider.baseUrl,
        organizationId: provider.organizationId,
    });
}

export function assertAiExecutionTargetHasModel<R extends ModelRole>(target: AiExecutionTarget<R>): asserts target is AiExecutionTarget<R> & { model: ChatModel } {
    if (!target.model) {
        throw new Error('AI model was not initialized for local execution.');
    }
}

export type { AiExecutionSource };
