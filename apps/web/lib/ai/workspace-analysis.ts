import { createGuestModel } from './guest-model';
import type { GuestTrial } from './guest-trial';
import 'server-only';

import { ActionError } from '@dory/actions';
import type { DBService } from '@dory/database';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { generateText as generateProviderText } from 'ai';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { buildCloudForwardHeaders, cloudRequestSignal } from './execution/cloud-route-proxy';
import { requireLocalAiModel, resolveAiExecution, type AiExecution } from '@/lib/ai/execution/resolver';
import { generateText } from './gateway';
import { generateStructuredJson, type StructuredJsonOptions } from './structured-output';
import { tableSummarySchema } from './core/table-summary';
import { resultInsightsResponseSchema } from './core/result-insights';
import { withHostedAiTracing, type TraceIdentity } from './langfuse';
import { compileSystemPrompt } from './model/compile-system';
import { getProviderModelPresets, resolveModelName } from './model/presets';
import { getChatModel } from './model/providers';

export const workspaceAnalysisRequest = z.object({
    feature: z.enum(['table_summary', 'result_insights']),
    prompt: z.string().min(1).max(500000),
    structured: z.boolean().optional(),
});
type Analysis = z.infer<typeof workspaceAnalysisRequest>;
type Identity = { organizationId: string; userId?: string | null };
type Options = Analysis &
    Identity & {
        req?: NextRequest | null;
        requestedModel?: string | null;
        defaultModelName?: string;
        promptVersion?: number;
        algoVersion?: number;
    };

function roleFor(feature: Analysis['feature']) {
    return feature === 'table_summary' ? 'table_summary' : 'action';
}

function generationOptions({ feature, prompt }: Analysis, preset: ReturnType<typeof getProviderModelPresets>['action']) {
    return {
        prompt,
        instructions: compileSystemPrompt(preset.system),
        temperature: feature === 'result_insights' ? 0.2 : preset.temperature,
        maxOutputTokens: feature === 'result_insights' ? 900 : (preset.maxOutputTokens ?? 512),
        topP: feature === 'table_summary' ? 1 : undefined,
    };
}

export async function resolveAnalysisBillingOrganization(db: DBService, userId: string, activeId: string | null) {
    if (activeId) return (await db.organizations.isUserInOrganization(userId, activeId)) ? activeId : null;
    // A fresh sign-in can precede the first active-team selection.
    const memberships = (await db.organizations.listByUser(userId)).filter(member => member.status == null || member.status === 'active');
    return memberships.length === 1 ? memberships[0].organizationId : null;
}

async function generateAnalysisJson(feature: Analysis['feature'], call: StructuredJsonOptions) {
    const schema = feature === 'table_summary' ? tableSummarySchema : resultInsightsResponseSchema;
    return JSON.stringify(await generateStructuredJson({ ...call, schema }));
}

// Only the serving deployment selects credentials, verifies quota and records hosted usage.
export async function generateHostedWorkspaceAnalysis(input: Analysis, identity: { organizationId: string; userId: string; sessionId?: string }, abortSignal?: AbortSignal) {
    const provider = process.env.DORY_AI_PROVIDER || 'openai';
    const modelName = resolveModelName(roleFor(input.feature));
    const call = {
        abortSignal,
        ...generationOptions(input, getProviderModelPresets(provider)[roleFor(input.feature)]),
        model: withHostedAiTracing(getChatModel(modelName), 'global', input.feature, identity),
        context: { ...identity, feature: input.feature, model: modelName, provider },
    };
    // Existing desktops request a text envelope and supply their own analysis instructions.
    return input.structured ? generateAnalysisJson(input.feature, call) : (await generateText(call)).text;
}

export async function generateGuestWorkspaceAnalysis(input: Analysis, trial: GuestTrial, abortSignal: AbortSignal, identity: TraceIdentity) {
    const role = roleFor(input.feature);
    const call = {
        ...generationOptions(input, getProviderModelPresets()[role]),
        model: createGuestModel(trial, withHostedAiTracing(getChatModel(resolveModelName(role)), 'global', input.feature, identity)),
        abortSignal,
        maxRetries: 0,
    };
    return input.structured ? generateAnalysisJson(input.feature, call) : (await generateProviderText(call)).text;
}

async function requestHostedAnalysis(options: Options, { cloudApiBaseUrl: base, guestAuth, consentSignal }: AiExecution) {
    const { req, userId } = options;
    const session = req && (await getSessionFromRequest(req));
    if (!req || !userId || session?.user.id !== userId || (isAnonymousUser(session.user) && !guestAuth)) {
        throw new ActionError('ACTION_FORBIDDEN', 'Sign in to use Dory hosted AI.', { status: 401 });
    }
    if (!base) throw new ActionError('ACTION_EXECUTION_FAILED', 'Dory hosted AI is unavailable.', { status: 503 });
    const headers = buildCloudForwardHeaders(req, base);
    headers.delete('x-connection-id');
    headers.set('content-type', 'application/json');
    const url = new URL('/api/ai/workspace-analysis', base);
    const body = JSON.stringify({ feature: options.feature, prompt: options.prompt, structured: true });
    const response = await (
        guestAuth
            ? guestAuth.post(url, body, req.signal)
            : fetch(url, {
                  method: 'POST',
                  headers,
                  body,
                  signal: cloudRequestSignal(consentSignal, req.signal),
                  cache: 'no-store',
                  redirect: 'error',
              })
    ).catch((cause: unknown) => {
        if (req.signal.aborted) throw cause;
        throw new ActionError(
            'ACTION_EXECUTION_FAILED',
            guestAuth && cause instanceof Error && cause.message.startsWith('AI_GUEST_') ? cause.message : 'Unable to reach Dory hosted AI.',
            { status: 503, cause },
        );
    });
    if (!response.ok) {
        const code = response.headers.get('x-dory-model-error-code');
        if (guestAuth && code?.startsWith('AI_GUEST_')) throw new ActionError('ACTION_EXECUTION_FAILED', code, { status: response.status });
        if (response.status === 401 || response.status === 403) {
            throw new ActionError('ACTION_FORBIDDEN', 'Your account cannot use Dory hosted AI.', { status: response.status });
        }
        throw new ActionError('ACTION_EXECUTION_FAILED', response.status === 429 ? 'Dory hosted AI quota exceeded.' : 'Dory hosted AI is unavailable.', {
            status: response.status,
        });
    }
    return z.object({ text: z.string() }).parse(await response.json()).text;
}

export async function generateWorkspaceAnalysisText(options: Options) {
    const { organizationId, userId, req, feature, requestedModel, defaultModelName, promptVersion, algoVersion } = options;
    const execution = await resolveAiExecution({
        purpose: 'workspace-analysis',
        role: roleFor(feature),
        req,
        organizationId,
        requestedModel,
        defaultModelName,
        traceIdentity: req ? undefined : { userId },
    });
    if (execution.transport === 'cloud') return requestHostedAnalysis(options, execution);

    const call = { ...generationOptions(options, execution.preset), model: requireLocalAiModel(execution), abortSignal: req?.signal };
    if (getRuntimeForServer() === 'desktop') return generateAnalysisJson(feature, call);

    return generateAnalysisJson(feature, {
        ...call,
        context: { organizationId, userId, feature, promptVersion, algoVersion, model: execution.modelName, provider: execution.providerKey, gateway: execution.gateway },
    });
}
