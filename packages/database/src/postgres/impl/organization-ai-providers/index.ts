import { and, desc, eq, inArray } from 'drizzle-orm';

import { getClient } from '@dory/database/postgres/client';
import {
    organizationAiProviders,
    retrievalProviderModels,
    workProviderModels,
    type RetrievalProviderModel,
    type WorkProviderModel,
} from '@dory/database/postgres/schemas/organization-ai-providers';
import { translateDatabase } from '@dory/database/i18n';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { decrypt, encrypt } from '@dory/shared';
import type { PostgresDBClient } from '@dory/shared';

export const ORGANIZATION_AI_PROVIDERS = [
    'openai',
    'cohere',
    'jina',
    'anthropic',
    'google',
    'qwen',
    'kimi',
    'glm',
    'minimax',
    'xai',
    'meta',
    'azure-openai',
    'openrouter',
    'openai-compatible',
    'codex-agent',
    'claude-code-agent',
    'cloudflare',
    'cloudflare-gateway',
] as const;

export type OrganizationAiProviderType = (typeof ORGANIZATION_AI_PROVIDERS)[number];
export type OrganizationAiProviderRecord = typeof organizationAiProviders.$inferSelect;

export type OrganizationAiProviderPublic = {
    id: string;
    organizationId: string;
    provider: OrganizationAiProviderType;
    model: string;
    retrievalModels?: RetrievalProviderModel[];
    baseUrl: string | null;
    enabled: boolean;
    isDefault: boolean;
    hasKey: boolean;
    keyHint: string | null;
    createdAt: string | null;
    updatedAt: string | null;
};

export type OrganizationAiProviderResolved = OrganizationAiProviderPublic & {
    apiKey: string | null;
};

export type OrganizationAiProviderCreateInput = {
    organizationId: string;
    provider: OrganizationAiProviderType;
    model: string;
    retrievalModels?: RetrievalProviderModel[];
    baseUrl?: string | null;
    apiKey?: string | null;
    enabled?: boolean;
    isDefault?: boolean;
    createdByUserId?: string | null;
    updatedByUserId?: string | null;
};

export type OrganizationAiProviderUpdateInput = {
    organizationId: string;
    id: string;
    provider?: OrganizationAiProviderType;
    model?: string;
    retrievalModels?: RetrievalProviderModel[];
    baseUrl?: string | null;
    apiKey?: string | null;
    enabled?: boolean;
    isDefault?: boolean;
    updatedByUserId?: string | null;
};

function normalizeString(value?: string | null): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

export function isOrganizationAiProvider(value: string): value is OrganizationAiProviderType {
    return ORGANIZATION_AI_PROVIDERS.includes(value as OrganizationAiProviderType);
}

export function buildOrganizationAiKeyHint(apiKey: string): string {
    const trimmed = apiKey.trim();
    if (!trimmed) return '';
    if (trimmed.length <= 8) return '*'.repeat(trimmed.length);
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function normalizeProvider(value?: string | null): OrganizationAiProviderType | null {
    const normalized = normalizeString(value)?.toLowerCase() ?? null;
    if (!normalized) return null;
    return isOrganizationAiProvider(normalized) ? normalized : null;
}

export function serializeOrganizationAiProvider(record: OrganizationAiProviderRecord): OrganizationAiProviderPublic {
    const provider = normalizeProvider(record.provider);
    if (!provider) {
        throw new DatabaseError('Saved organization AI provider is not supported', 500);
    }

    return {
        id: record.id,
        organizationId: record.organizationId,
        provider,
        model: normalizeString(record.model) ?? '',
        baseUrl: normalizeString(record.baseUrl),
        enabled: record.enabled,
        isDefault: record.isDefault,
        hasKey: Boolean(record.apiKeyEncrypted),
        keyHint: normalizeString(record.keyHint),
        createdAt: record.createdAt ? record.createdAt.toISOString() : null,
        updatedAt: record.updatedAt ? record.updatedAt.toISOString() : null,
    };
}

async function resolveOrganizationAiProvider(record: OrganizationAiProviderRecord): Promise<OrganizationAiProviderResolved> {
    return {
        ...serializeOrganizationAiProvider(record),
        apiKey: record.apiKeyEncrypted ? await decrypt(record.apiKeyEncrypted) : null,
    };
}

type ProviderTransaction = Parameters<Parameters<PostgresDBClient['transaction']>[0]>[0];

// Update the catalog atomically with the credential record. An organization may
// choose one default per purpose, independently from its default chat provider.
async function replaceRetrievalModels(tx: ProviderTransaction, organizationId: string, configId: string, models: RetrievalProviderModel[]) {
    const scoped = eq(retrievalProviderModels.organizationId, organizationId);
    await tx.delete(retrievalProviderModels).where(and(scoped, eq(retrievalProviderModels.configId, configId)));
    if (!models.length) return;
    const defaults = models.filter(model => model.isDefault).map(model => model.purpose);
    if (defaults.length) {
        await tx
            .update(retrievalProviderModels)
            .set({ isDefault: false })
            .where(and(scoped, eq(retrievalProviderModels.isDefault, true), inArray(retrievalProviderModels.purpose, defaults)));
    }
    await tx.insert(retrievalProviderModels).values(models.map(model => ({ ...model, organizationId, configId })));
}

export class PostgresOrganizationAiProvidersRepository {
    private db!: PostgresDBClient;

    async init(db?: PostgresDBClient) {
        try {
            this.db = db ?? ((await getClient()) as PostgresDBClient);
            if (!this.db) {
                throw new DatabaseError(translateDatabase('Database.Errors.ConnectionFailed'), 500);
            }
        } catch (e) {
            console.error(translateDatabase('Database.Logs.InitFailed'), e);
            throw new DatabaseError(translateDatabase('Database.Errors.InitFailed'), 500);
        }
    }

    async list(organizationId: string, includeRetrieval = false): Promise<OrganizationAiProviderPublic[]> {
        const rows = await this.db
            .select()
            .from(organizationAiProviders)
            .where(eq(organizationAiProviders.organizationId, organizationId))
            .orderBy(desc(organizationAiProviders.isDefault), desc(organizationAiProviders.updatedAt));

        if (!includeRetrieval) return rows.map(serializeOrganizationAiProvider);
        const models = await this.db.select().from(retrievalProviderModels).where(eq(retrievalProviderModels.organizationId, organizationId));
        return rows.map(row => ({
            ...serializeOrganizationAiProvider(row),
            retrievalModels: models
                .filter(model => model.configId === row.id)
                .map(({ purpose, protocol, model, dimensions, enabled, isDefault }) => ({ purpose, protocol, model, dimensions, enabled, isDefault })),
        }));
    }

    private async getRecord(organizationId: string, id: string) {
        const [record] = await this.db
            .select()
            .from(organizationAiProviders)
            .where(and(eq(organizationAiProviders.organizationId, organizationId), eq(organizationAiProviders.id, id)))
            .limit(1);
        return record;
    }

    async get(organizationId: string, id: string): Promise<OrganizationAiProviderPublic | null> {
        const record = await this.getRecord(organizationId, id);
        return record ? serializeOrganizationAiProvider(record) : null;
    }

    async getResolved(organizationId: string, id: string): Promise<OrganizationAiProviderResolved | null> {
        const record = await this.getRecord(organizationId, id);
        return record ? resolveOrganizationAiProvider(record) : null;
    }

    async resolveRetrieval(organizationId: string, configId: string, purpose: RetrievalProviderModel['purpose'], model: string) {
        const [match] = await this.db
            .select({ provider: organizationAiProviders, retrieval: retrievalProviderModels })
            .from(organizationAiProviders)
            .innerJoin(
                retrievalProviderModels,
                and(eq(retrievalProviderModels.configId, organizationAiProviders.id), eq(retrievalProviderModels.organizationId, organizationAiProviders.organizationId)),
            )
            .where(
                and(
                    eq(organizationAiProviders.organizationId, organizationId),
                    eq(organizationAiProviders.id, configId),
                    eq(organizationAiProviders.enabled, true),
                    eq(retrievalProviderModels.enabled, true),
                    eq(retrievalProviderModels.purpose, purpose),
                    eq(retrievalProviderModels.model, model),
                ),
            )
            .limit(1);
        if (!match) return null;
        return { provider: await resolveOrganizationAiProvider(match.provider), retrieval: match.retrieval };
    }

    async getDefault(organizationId: string): Promise<OrganizationAiProviderPublic | null> {
        const [record] = await this.db
            .select()
            .from(organizationAiProviders)
            .where(and(eq(organizationAiProviders.organizationId, organizationId), eq(organizationAiProviders.enabled, true), eq(organizationAiProviders.isDefault, true)))
            .limit(1);

        return record ? serializeOrganizationAiProvider(record) : null;
    }

    async getDefaultResolved(organizationId: string): Promise<OrganizationAiProviderResolved | null> {
        const [record] = await this.db
            .select()
            .from(organizationAiProviders)
            .where(and(eq(organizationAiProviders.organizationId, organizationId), eq(organizationAiProviders.enabled, true), eq(organizationAiProviders.isDefault, true)))
            .limit(1);

        return record ? resolveOrganizationAiProvider(record) : null;
    }

    async clearDefault(organizationId: string): Promise<void> {
        await this.db.update(organizationAiProviders).set({ isDefault: false, updatedAt: new Date() }).where(eq(organizationAiProviders.organizationId, organizationId));
    }

    async create(input: OrganizationAiProviderCreateInput): Promise<OrganizationAiProviderPublic> {
        const trimmedApiKey = normalizeString(input.apiKey);
        const existingDefault = await this.getDefault(input.organizationId);
        const isDefault = Boolean(normalizeString(input.model)) && (input.isDefault ?? !existingDefault);
        const values = {
            organizationId: input.organizationId,
            provider: input.provider,
            model: normalizeString(input.model) ?? '',
            baseUrl: normalizeString(input.baseUrl),
            apiKeyEncrypted: trimmedApiKey ? await encrypt(trimmedApiKey) : null,
            keyHint: trimmedApiKey ? buildOrganizationAiKeyHint(trimmedApiKey) : null,
            enabled: input.enabled ?? true,
            isDefault,
            createdByUserId: input.createdByUserId ?? input.updatedByUserId ?? null,
            updatedByUserId: input.updatedByUserId ?? input.createdByUserId ?? null,
            updatedAt: new Date(),
        };

        const record = await this.db.transaction(async tx => {
            if (isDefault) {
                await tx.update(organizationAiProviders).set({ isDefault: false, updatedAt: new Date() }).where(eq(organizationAiProviders.organizationId, input.organizationId));
            }

            const [created] = await tx.insert(organizationAiProviders).values(values).returning();
            if (created && input.retrievalModels?.length) await replaceRetrievalModels(tx, input.organizationId, created.id, input.retrievalModels);
            return created;
        });

        if (!record) {
            throw new DatabaseError('Failed to create organization AI provider', 500);
        }

        return serializeOrganizationAiProvider(record);
    }

    async update(input: OrganizationAiProviderUpdateInput): Promise<OrganizationAiProviderPublic> {
        const [existing] = await this.db
            .select()
            .from(organizationAiProviders)
            .where(and(eq(organizationAiProviders.organizationId, input.organizationId), eq(organizationAiProviders.id, input.id)))
            .limit(1);

        if (!existing) {
            throw new DatabaseError('Organization AI provider not found', 404);
        }

        const trimmedApiKey = normalizeString(input.apiKey);
        const nextEnabled = input.enabled ?? existing.enabled;
        const model = input.model === undefined ? existing.model : (normalizeString(input.model) ?? '');
        const nextIsDefault = nextEnabled && model ? (input.isDefault ?? existing.isDefault) : false;
        const values = {
            provider: input.provider ?? normalizeProvider(existing.provider) ?? 'openai',
            model,
            baseUrl: input.baseUrl === undefined ? normalizeString(existing.baseUrl) : normalizeString(input.baseUrl),
            apiKeyEncrypted: trimmedApiKey ? await encrypt(trimmedApiKey) : input.apiKey === null ? null : existing.apiKeyEncrypted,
            keyHint: trimmedApiKey ? buildOrganizationAiKeyHint(trimmedApiKey) : input.apiKey === null ? null : existing.keyHint,
            enabled: nextEnabled,
            isDefault: nextIsDefault,
            updatedByUserId: input.updatedByUserId ?? null,
            updatedAt: new Date(),
        };

        const record = await this.db.transaction(async tx => {
            if (nextIsDefault) {
                await tx.update(organizationAiProviders).set({ isDefault: false, updatedAt: new Date() }).where(eq(organizationAiProviders.organizationId, input.organizationId));
            }

            const [updated] = await tx
                .update(organizationAiProviders)
                .set(values)
                .where(and(eq(organizationAiProviders.organizationId, input.organizationId), eq(organizationAiProviders.id, input.id)))
                .returning();
            if (updated && (input.retrievalModels || values.provider !== existing.provider)) {
                await replaceRetrievalModels(tx, input.organizationId, updated.id, input.retrievalModels ?? []);
            }
            return updated;
        });

        if (!record) {
            throw new DatabaseError('Failed to update organization AI provider', 500);
        }

        return serializeOrganizationAiProvider(record);
    }

    async getWorkModels(organizationId: string, configId: string, provider: string) {
        const [row] = await this.db
            .select({ models: workProviderModels.models })
            .from(workProviderModels)
            .where(and(eq(workProviderModels.organizationId, organizationId), eq(workProviderModels.configId, configId), eq(workProviderModels.provider, provider)));
        return row?.models;
    }

    async listWorkModelLists(organizationId: string) {
        return this.db.select().from(workProviderModels).where(eq(workProviderModels.organizationId, organizationId));
    }

    async setWorkModels(organizationId: string, configId: string, provider: string, models: WorkProviderModel[] | null) {
        if (models === null) {
            await this.db
                .delete(workProviderModels)
                .where(and(eq(workProviderModels.organizationId, organizationId), eq(workProviderModels.configId, configId), eq(workProviderModels.provider, provider)));
            return;
        }
        await this.db
            .insert(workProviderModels)
            .values({ organizationId, configId, provider, models })
            .onConflictDoUpdate({
                target: [workProviderModels.organizationId, workProviderModels.configId, workProviderModels.provider],
                set: { models },
            });
    }

    async delete(organizationId: string, id: string): Promise<boolean> {
        return this.db.transaction(async tx => {
            const deleted = await tx
                .delete(organizationAiProviders)
                .where(and(eq(organizationAiProviders.organizationId, organizationId), eq(organizationAiProviders.id, id)))
                .returning({ id: organizationAiProviders.id });

            await tx.delete(workProviderModels).where(and(eq(workProviderModels.organizationId, organizationId), eq(workProviderModels.configId, id)));
            return deleted.length > 0;
        });
    }
}
