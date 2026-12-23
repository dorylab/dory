import { validateWorkEffort, workReasoningLevels } from '@/lib/ai/model/work-reasoning';
import type { NextRequest } from 'next/server';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { cloudflareWorkModels, describeCloudflareWorkModel, isCloudflareProvider, unavailableCloudRoutes } from '@/lib/ai/model/cloudflare-work-catalog';
import { z } from 'zod';
import type { DBService } from '@dory/database';
import type { OrganizationAiProviderPublic } from '@dory/database/postgres/impl/organization-ai-providers';
import { getAiProviderResolution, getGlobalAiProviderStatusFromEnv, isOrganizationAiProviderConfigured } from '@dory/ee/ai/organization-ai-providers';
import { AI_PROVIDER_MODEL_OPTIONS, AI_PROVIDER_OPTIONS, isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { fetchDesktopCloud } from '@/lib/server/desktop-cloud';
import { USE_CLOUD_AI } from '@/app/config/app';
import {
    GUEST_WORK_CONFIG_ID,
    workSelectionKey,
    WORK_MODEL_UNAVAILABLE,
    type WorkProviderCatalog,
    type WorkProviderModel,
    type WorkModelCatalog,
} from '@/lib/work-documents/model-selection';
import { assertLocalAiBridgeAvailable, localAiBridgeSupportsDoryMcpTools, parseLocalAiBridgeTarget } from './local-ai/bridge';
import { assertLocalAiAgentAvailable } from './local-ai/detection';
import { resolveGlobalAiProviderForRequest } from './organization-ai-providers/cloud-system-provider';
import { resolveOrganizationAiProviderEntitlementForRequest } from './organization-ai-providers/entitlement';

export async function canUseWorkModel(db: DBService, row: OrganizationAiProviderPublic | null, entitled: boolean) {
    if (!row?.enabled || !isOrganizationAiProviderConfigured(row)) return false;
    if (!isLocalAiAgentProvider(row.provider)) return entitled;
    try {
        const bridgeId = parseLocalAiBridgeTarget(row.baseUrl);
        if (bridgeId) {
            const bridge = await assertLocalAiBridgeAvailable(db, row.organizationId, row.provider, bridgeId);
            return bridge.capabilities?.chatCheckpoints === 1 && (row.provider !== 'codex-agent' || localAiBridgeSupportsDoryMcpTools(bridge.capabilities));
        }
        await assertLocalAiAgentAvailable(row.provider);
        return true;
    } catch {
        return false;
    }
}

const cloudCatalogSchema = z.object({
    configId: z.string().startsWith('system/'),
    provider: z.string(),
    label: z.string(),
    baseModel: z.string(),
    catalogMode: z.enum(['automatic', 'custom']).optional(),
    models: z
        .array(
            z.object({
                id: z.string().min(1),
                label: z.string().min(1),
                family: z.string().optional(),
                api: z.literal('catalog').optional(),
                supportsTools: z.literal(false).optional(),
            }),
        )
        .min(1),
});

export function resolveWorkModelId(models: WorkProviderModel[], baseModel: string, selectedId: string | null | undefined, followDefault: boolean) {
    const id = selectedId ?? (followDefault ? models[0]?.id : baseModel);
    if (!id || !models.some(model => model.id === id && !model.unavailable && model.supportsTools !== false)) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
    return id;
}

async function providerCatalog(db: DBService, organizationId: string, config: Omit<WorkProviderCatalog, 'models'>, saved?: WorkProviderModel[]): Promise<WorkProviderCatalog> {
    if (!isCloudflareProvider(config.provider)) return { ...config, models: saved ?? [{ id: config.baseModel, label: config.baseModel }] };
    const row = config.configId.startsWith('system/') ? null : await db.organizationAiProviders.getResolved(organizationId, config.configId);
    if (!config.configId.startsWith('system/') && !row?.apiKey) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
    const models = await cloudflareWorkModels(config.baseModel, row ? { apiKey: row.apiKey ?? '', baseURL: row.baseUrl ?? undefined } : undefined);
    if (saved) {
        // Retain custom labels and private routes while respecting explicit account capabilities.
        const byId = new Map(models.map(model => [model.id, model]));
        return { ...config, catalogMode: 'custom', models: saved.map(model => ({ ...(byId.get(model.id) ?? describeCloudflareWorkModel(model)), ...model })) };
    }
    return { ...config, catalogMode: 'automatic', models };
}

export async function organizationWorkProvider(db: DBService, organizationId: string, row: OrganizationAiProviderPublic, saved?: WorkProviderModel[]) {
    const label = AI_PROVIDER_OPTIONS.find(option => option.value === row.provider)?.label ?? row.provider;
    return providerCatalog(db, organizationId, { configId: row.id, provider: row.provider, label, baseModel: row.model }, saved);
}

// The Dory deployment can still list retired routes in older catalogs. Keep
// saved IDs visible and do not silently switch the user's default or custom gateway.
export function desktopWorkCatalog(source: WorkProviderCatalog, baseUrl: string): WorkProviderCatalog {
    if (!isCloudflareProvider(source.provider)) return source;
    const hosted = new URL(baseUrl).origin === 'https://app.getdory.dev';
    return {
        ...source,
        models: source.models.map(model => ({
            ...describeCloudflareWorkModel(model),
            ...(hosted && unavailableCloudRoutes.has(model.id) ? { unavailable: true as const } : {}),
        })),
    };
}

export async function deployedWorkProvider(db: DBService, organizationId: string, req?: NextRequest): Promise<WorkProviderCatalog | null> {
    if (USE_CLOUD_AI) {
        if (isAnonymousUser((await getSessionFromRequest(req))?.user))
            return { configId: GUEST_WORK_CONFIG_ID, provider: 'dory-guest', label: 'Dory AI', baseModel: 'default', models: [{ id: 'default', label: 'Dory AI' }] };
        const cloud = await fetchDesktopCloud('/api/data-agent?view=deployed-work-models');
        if (!cloud.response?.ok) return null;
        const payload = await cloud.response.json().catch(() => null);
        const parsed = cloudCatalogSchema.safeParse(payload?.provider);
        return parsed.success && cloud.baseUrl ? desktopWorkCatalog(parsed.data, cloud.baseUrl) : null;
    }
    const system = getGlobalAiProviderStatusFromEnv();
    if (!system.configured) return null;
    const configId = 'system/' + system.provider;
    const models = await db.organizationAiProviders.getWorkModels(organizationId, configId, system.provider);
    return providerCatalog(db, organizationId, { configId, provider: system.provider, label: system.providerLabel, baseModel: system.model }, models);
}

const modelLabels = new Map(Object.values(AI_PROVIDER_MODEL_OPTIONS).flat().map(option => [option.value.toLowerCase(), option.label]));

function workModelLabel({ id, label }: WorkProviderModel) {
    const name = id.split('/').at(-1) ?? id;
    // A gateway can supply either the full route or just its last segment as the default label.
    if (label !== id && label !== name) return label;
    return modelLabels.get(name.toLowerCase()) ?? label.replace(/^gpt-(?=\d)/i, 'GPT-');
}

export async function listWorkProviders(db: DBService, organizationId: string) {
    const [rows, entitlement, globalProvider, lists, system] = await Promise.all([
        db.organizationAiProviders.list(organizationId),
        resolveOrganizationAiProviderEntitlementForRequest(db, organizationId),
        resolveGlobalAiProviderForRequest(),
        db.organizationAiProviders.listWorkModelLists(organizationId),
        deployedWorkProvider(db, organizationId),
    ]);
    const { activeProvider } = getAiProviderResolution({
        organizationProviders: rows,
        globalProvider,
        entitlementMode: entitlement.entitlementMode,
        billingPlan: entitlement.billingPlan,
    });
    const available = await Promise.all(
        rows.map(async row => {
            if (!(await canUseWorkModel(db, row, entitlement.capability.enabled))) return null;
            const saved = lists.find(list => list.configId === row.id && list.provider === row.provider);
            return organizationWorkProvider(db, organizationId, row, saved?.models);
        }),
    );
    const configs = available.filter(row => row !== null);
    const sources = (system ? [system, ...configs] : configs).filter(source => source.models.length > 0);
    const providers: WorkProviderCatalog[] = sources.map(source => {
        const duplicate = sources.some(other => other.configId !== source.configId && other.label === source.label);
        return {
            ...source,
            label: duplicate ? source.label + ' · ' + source.configId.slice(-8) : source.label,
        };
    });
    const defaultId = activeProvider.source === 'organization' ? rows.find(row => row.isDefault)?.id : system?.configId;
    const current = providers.find(row => row.configId === defaultId);
    return {
        providers,
        defaultModelKey: current ? workSelectionKey(current.configId, current.models[0].id) : null,
        defaultModelLabel: current ? current.label + ' · ' + workModelLabel(current.models[0]) : activeProvider.configured ? activeProvider.displayName : null,
    };
}

const featuredFamilies = new Map(['Kimi', 'GLM', 'MiniMax'].map((name, index) => [name, index]));

function pickerModels(provider: WorkProviderCatalog) {
    if (provider.catalogMode !== 'automatic') return provider.models;
    const rank = (model: WorkProviderModel) => featuredFamilies.get(model.family?.split(' · ')[0] ?? '') ?? featuredFamilies.size;
    return [...provider.models].sort((a, b) => rank(a) - rank(b));
}

export async function listWorkModels(db: DBService, organizationId: string, userId: string): Promise<WorkModelCatalog> {
    const { providers, defaultModelLabel, defaultModelKey } = await listWorkProviders(db, organizationId);
    return {
        userId,
        organizationId,
        defaultModelLabel,
        defaultModelKey,
        aiModelOptions: providers.flatMap(provider =>
            pickerModels(provider).map(model => ({
                id: provider.configId,
                providerLabel: provider.label,
                reasoningLevels: workReasoningLevels(provider.provider, model.id),
                modelId: model.id,
                ...(model.unavailable ? { unavailable: true as const } : {}),
                ...(model.supportsTools === false ? { supportsTools: false as const } : {}),
                ...(model.family ? { family: model.family } : {}),
                label: workModelLabel(model),
                baseModel: provider.baseModel,
            })),
        ),
    };
}

export async function configureWorkModels(db: DBService, organizationId: string, configId: string, provider: string, models: WorkProviderModel[] | null) {
    // The hosted guest model is selected by the service. Never forward edits to the cloud.
    if (configId === GUEST_WORK_CONFIG_ID) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 403);
    const { providers } = await listWorkProviders(db, organizationId);
    if (!providers.some(row => row.configId === configId && row.provider === provider)) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
    if (models === null && !isCloudflareProvider(provider)) throw new DatabaseError('Automatic catalog requires Cloudflare Gateway.', 400);
    if (USE_CLOUD_AI && configId.startsWith('system/')) {
        const cloud = await fetchDesktopCloud('/api/organization/ai-providers/work-models', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ configId, provider, models }),
        });
        if (!cloud.response?.ok) throw new DatabaseError('Unable to save deployment models.', cloud.response?.status ?? 503);
        return;
    }
    await db.organizationAiProviders.setWorkModels(organizationId, configId, provider, models);
}

export async function saveWorkModel(
    db: DBService,
    owner: { organizationId: string; userId: string },
    sessionId: string,
    configId: string | null,
    modelId?: string | null,
    requestedEffort?: unknown,
) {
    let effort;
    if (configId !== null || requestedEffort != null) {
        const { providers, defaultModelKey } = await listWorkProviders(db, owner.organizationId);
        const config = providers.find(row => (configId === null ? workSelectionKey(row.configId, row.models[0].id) === defaultModelKey : row.configId === configId));
        if (!config) throw new DatabaseError(WORK_MODEL_UNAVAILABLE, 409);
        const resolved = resolveWorkModelId(config.models, config.baseModel, modelId, configId === null);
        effort = validateWorkEffort(requestedEffort, workReasoningLevels(config.provider, resolved));
    }
    await db.chat.setWorkModelConfig({ ...owner, sessionId, configId, modelId, effort });
}
