import 'server-only';

import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { isGlobalAiProviderConfiguredFromEnv } from '@dory/ee/ai/organization-ai-providers';
import { USE_CLOUD_AI } from '@/app/config/app';
import { canManageAiSettings, type AiAvailability, type AiPurpose } from '@/lib/ai/availability';
import { isAiSetupError } from '@/lib/ai/errors';
import { resolveAiExecutionTargetForOrganization } from '@/lib/ai/model/execution';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import type { OrganizationAccess } from './authz';
import { isLocalUserRequest } from './desktop-cloud';
import { resolveDesktopCloudGlobalAiProvider } from './organization-ai-providers/cloud-system-provider';
import { listWorkProviders } from './work-model-selection';

type AvailabilityContext = {
    req: NextRequest;
    db: DBService;
    organizationId: string;
    access: OrganizationAccess | null;
    anonymous: boolean;
    purpose: AiPurpose;
};

async function defaultStatus({ req, db, organizationId, anonymous, purpose }: AvailabilityContext): Promise<AiAvailability['status']> {
    // Stop before model construction, guest authorization and trial issuance.
    try {
        const target = await resolveAiExecutionTargetForOrganization(purpose === 'workspace-analysis' ? 'action' : 'chat', {
            req,
            db,
            organizationId,
            localUser: isLocalUserRequest(req.headers),
            personalAnalysis: USE_CLOUD_AI && purpose === 'workspace-analysis',
            workModelConfigId: purpose === 'work' ? null : undefined,
            useCloudAi: USE_CLOUD_AI,
            cloudApiBaseUrl: getCloudApiBaseUrl(),
            allowCloudProxy: true,
            includeModel: false,
        });
        if (target.source === 'organization') return 'ready';
        if (!target.shouldUseCloudProxy) return isGlobalAiProviderConfiguredFromEnv() ? 'ready' : 'missing';
        if (anonymous) return 'guest';
        if (target.cloudWorkConfigId) return 'hosted';
        // The route is known even if the optional deployment status is offline.
        // Keep the consent check on that route and let generation report outages.
        const deployment = await resolveDesktopCloudGlobalAiProvider(AbortSignal.timeout(2500)).catch(() => null);
        return deployment?.configured === false ? 'missing' : 'hosted';
    } catch (error) {
        return isAiSetupError(error) ? 'missing' : 'unknown';
    }
}

export async function resolveAiAvailability(context: AvailabilityContext): Promise<AiAvailability> {
    const { access, anonymous, purpose, db, organizationId } = context;
    const canManage = canManageAiSettings(access, anonymous);
    let status = await defaultStatus(context);
    if (!USE_CLOUD_AI && purpose === 'work' && status === 'missing') {
        // A saved Work session can still execute on a non-default model.
        try {
            const { providers } = await listWorkProviders(db, organizationId);
            if (providers.some(provider => provider.models.some(model => !model.unavailable && model.supportsTools !== false))) status = 'unknown';
        } catch {
            status = 'unknown';
        }
    }
    return { status, canManage };
}
