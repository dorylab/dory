import { NextResponse } from 'next/server';
import { z } from 'zod';

import { retrievalConfigSchema, testRetrievalModel, validRetrievalModels } from '@/lib/server/ai/retrieval';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { testOrganizationAiProviderConfig, getOrganizationAiProviderTestErrorMessage } from '@/lib/server/organization-ai-providers/test-provider';
import { isAiProviderApiKeyRequired, isAiProviderAvailable, isAiProviderBaseUrlRequired, isAiProviderModelAllowed, isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { resolveOrganizationAiProviderEntitlementForRequest } from '@/lib/server/organization-ai-providers/entitlement';
import { assertLocalAiAgentAvailable } from '@/lib/server/local-ai/detection';
import { ResponseUtil } from '@/lib/result';
import { ErrorCodes } from '@dory/shared/errors';
import { ORGANIZATION_AI_PROVIDERS } from '@dory/database/postgres/impl/organization-ai-providers';

export const runtime = 'nodejs';

const testSchema = z.object({
    providerId: z.string().trim().min(1).optional(),
    provider: z.enum(ORGANIZATION_AI_PROVIDERS).default('openai'),
    model: z.string().trim().max(120),
    retrieval: retrievalConfigSchema.optional(),
    baseUrl: z.string().trim().max(500).optional().nullable(),
    apiKey: z.string().trim().max(2000).optional().nullable(),
});

export const POST = withOrganizationPermission('aiSettings.manage', async ({ req, db, organizationId }) => {
    const locale = await getApiLocale();
    const parsed = testSchema.safeParse(await req.json().catch(() => ({})));

    if (!parsed.success) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: parsed.error.issues[0]?.message ?? translateApi('Api.Errors.InvalidParams', undefined, locale),
            }),
            { status: 400 },
        );
    }

    const entitlement = await resolveOrganizationAiProviderEntitlementForRequest(db, organizationId);
    if (!entitlement.capability.enabled && !isLocalAiAgentProvider(parsed.data.provider)) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.FORBIDDEN,
                message: translateApi('Api.OrganizationAiProviders.OrganizationProviderUnavailableInOss', undefined, locale),
            }),
            { status: 403 },
        );
    }

    if (!isAiProviderAvailable(parsed.data.provider)) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi('Api.OrganizationAiProviders.UnsupportedProvider', undefined, locale),
            }),
            { status: 400 },
        );
    }

    const saved = parsed.data.providerId ? await db.organizationAiProviders.getResolved(organizationId, parsed.data.providerId) : null;
    if (parsed.data.providerId && !saved) {
        return NextResponse.json(ResponseUtil.error({ code: ErrorCodes.NOT_FOUND, message: translateApi('Api.OrganizationAiProviders.ProviderNotFound', undefined, locale) }), {
            status: 404,
        });
    }

    if (parsed.data.retrieval ? !validRetrievalModels(parsed.data, [parsed.data.retrieval]) : !isAiProviderModelAllowed(parsed.data.provider, parsed.data.model, saved)) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi('Api.OrganizationAiProviders.UnsupportedModel', undefined, locale),
            }),
            { status: 400 },
        );
    }

    if (isAiProviderBaseUrlRequired(parsed.data.provider) && !parsed.data.baseUrl) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi('Api.OrganizationAiProviders.BaseUrlRequired', undefined, locale),
            }),
            { status: 400 },
        );
    }

    const sameEndpoint = saved?.provider === parsed.data.provider && saved.baseUrl === (parsed.data.baseUrl || null);
    const apiKey = parsed.data.apiKey || (sameEndpoint ? saved.apiKey : null);
    if (isAiProviderApiKeyRequired(parsed.data.provider) && !apiKey) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi('Api.OrganizationAiProviders.ApiKeyRequired', undefined, locale),
            }),
            { status: 400 },
        );
    }

    if (isLocalAiAgentProvider(parsed.data.provider)) {
        try {
            await assertLocalAiAgentAvailable(parsed.data.provider, {
                db,
                organizationId,
                target: parsed.data.baseUrl,
            });
        } catch (error) {
            return NextResponse.json(
                ResponseUtil.error({
                    code: ErrorCodes.VALIDATION_ERROR,
                    message: error instanceof Error ? error.message : translateApi('Api.OrganizationAiProviders.LocalAgentUnavailable', undefined, locale),
                }),
                { status: 400 },
            );
        }
    }

    try {
        if (parsed.data.retrieval) {
            const test = await testRetrievalModel({ provider: parsed.data.provider, baseUrl: parsed.data.baseUrl, apiKey }, parsed.data.retrieval, req.signal);
            return NextResponse.json(ResponseUtil.success({ ok: true, ...test }));
        }
        const capabilities = await testOrganizationAiProviderConfig({
            signal: req.signal,
            provider: parsed.data.provider,
            model: parsed.data.model,
            baseUrl: parsed.data.baseUrl,
            apiKey,
            organizationId,
        });

        return NextResponse.json(ResponseUtil.success({ ok: capabilities.Text === 'Passed', capabilities }));
    } catch (error) {
        return NextResponse.json(
            ResponseUtil.error({
                code: ErrorCodes.VALIDATION_ERROR,
                message: translateApi(
                    'Api.OrganizationAiProviders.TestFailed',
                    {
                        reason: getOrganizationAiProviderTestErrorMessage(error),
                    },
                    locale,
                ),
            }),
            { status: 400 },
        );
    }
});
