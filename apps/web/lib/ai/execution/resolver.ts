import { desktopGuestAuthorization } from '../desktop-guest';
import type { GuestAuthorization } from '../desktop-guest-store';
import { createGuestModel, markGuestModel } from '../guest-model';
import { resolveGuestTrial, guestTrialEnabled, GuestTrialError } from '../guest-trial';
import 'server-only';

import type { LanguageModel } from 'ai';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';

import { resolvedRequestIdentity } from '@/lib/auth/session';
import type { TraceIdentity } from '../langfuse';
import { USE_CLOUD_AI } from '@/app/config/app';
import { createDoryCloudProxyLanguageModel } from '@/lib/ai/agents/cloud-proxy-model';
import { isMissingAiEnvError } from '@/lib/ai/errors';
import { assertAiExecutionTargetHasModel, resolveAiExecutionTargetForOrganization, type AiExecutionTarget } from '@/lib/ai/model/execution';
import type { ModelRole } from '@/lib/ai/model/types';
import { isLocalUserRequest } from '@/lib/server/desktop-cloud';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { buildCloudForwardHeaders, cloudRequestSignal, proxyCloudAiRoute } from './cloud-route-proxy';
import { normalizeAiProxyBody, resolveAiRouteDispatchPolicy, type AiRouteProxyBodyMode } from './route-dispatch-policy';

type AiProxyBodyBuilder<R extends ModelRole> = (execution: AiExecution<R>) => Promise<unknown> | unknown;

export type AiProxyOptions<R extends ModelRole> = {
    pathname: string;
    body?: unknown;
    buildBody?: AiProxyBodyBuilder<R>;
    bodyMode?: AiRouteProxyBodyMode;
};

export type ResolveAiExecutionOptions<R extends ModelRole> = {
    req?: NextRequest | null;
    traceIdentity?: TraceIdentity;
    db?: DBService | null;
    organizationId?: string | null;
    role: R;
    requestedModel?: string | null;
    workModelConfigId?: string | null;
    workModelId?: string | null;
    defaultModelName?: string | null;
    allowCloudProxy?: boolean;
    includeModel?: boolean;
    purpose?: 'workspace-analysis' | 'memory-learning';
};

export type AiExecution<R extends ModelRole = ModelRole> = AiExecutionTarget<R> & {
    traceIdentity?: TraceIdentity;
    transport: 'cloud' | 'local';
    forwardedModel: string | null;
    cloudApiBaseUrl: string | null;
    guest?: boolean;
    guestAuth?: GuestAuthorization;
    consentSignal?: AbortSignal;
};

export type AiLanguageModelExecution<R extends ModelRole = ModelRole> = Omit<AiExecution<R>, 'model'> & {
    model: LanguageModel;
};

export type AiRouteProxyResult<R extends ModelRole = ModelRole> = {
    execution: AiExecution<R>;
    proxiedResponse: Response | null;
};

export type AiForwardRequest = {
    url: string;
    headers: Headers;
    signal?: AbortSignal;
    transport: 'cloud' | 'local';
    forwardedModel: string | null;
};

async function resolveProxyBody<R extends ModelRole>(proxy: AiProxyOptions<R>, execution: AiExecution<R>): Promise<unknown | undefined> {
    if (proxy.buildBody) {
        return normalizeAiProxyBody(await proxy.buildBody(execution), proxy.bodyMode);
    }

    if (!('body' in proxy)) return undefined;

    return normalizeAiProxyBody(proxy.body, proxy.bodyMode);
}

function resolveRequestOrigin(req: NextRequest): string {
    try {
        return new URL(req.url).origin;
    } catch {
        return 'http://localhost:3000';
    }
}

export async function resolveAiExecution<R extends ModelRole>(options: ResolveAiExecutionOptions<R>): Promise<AiExecution<R>> {
    const cloudApiBaseUrl = getCloudApiBaseUrl();
    // Trial credentials are only accepted at the four hosted generation routes.
    if (options.req?.headers.has('x-dory-guest-token')) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
    const trial = options.req && guestTrialEnabled() ? await resolveGuestTrial(options.req) : null;
    const personalAnalysis = USE_CLOUD_AI && options.purpose === 'workspace-analysis';
    const target = await resolveAiExecutionTargetForOrganization(options.role, {
        personalAnalysis,
        traceIdentity: options.traceIdentity ?? resolvedRequestIdentity(options.req),
        req: options.req ?? undefined,
        // Trial calls use the deployment preset only. No account model, BYOK or Work override.
        ...(!trial && {
            localUser: options.req ? isLocalUserRequest(options.req.headers) : undefined,
            db: options.db,
            organizationId: options.organizationId ?? null,
            modelName: options.requestedModel ?? null,
            workModelConfigId: options.workModelConfigId,
            workModelId: options.workModelId,
            defaultModelName: options.defaultModelName,
        }),
        useCloudAi: USE_CLOUD_AI,
        cloudApiBaseUrl,
        allowCloudProxy: personalAnalysis || (options.allowCloudProxy ?? Boolean(options.req)),
        includeModel: options.includeModel,
    });
    const dispatch = resolveAiRouteDispatchPolicy(target);
    if (trial && target.model) target.model = createGuestModel(trial, target.model);
    let consentSignal: AbortSignal | undefined;
    let guestAuth: GuestAuthorization | undefined;
    if (dispatch.transport === 'cloud') {
        if (!options.req || !cloudApiBaseUrl) throw new Error('AI_GUEST_AUTH_REQUIRED');
        guestAuth = await desktopGuestAuthorization(options.req, cloudApiBaseUrl, signal => {
            consentSignal = signal;
        });
    }

    return {
        ...target,
        traceIdentity: options.traceIdentity,
        guest: !!(guestAuth || trial),
        guestAuth,
        consentSignal,
        transport: dispatch.transport,
        forwardedModel: dispatch.forwardedModel,
        cloudApiBaseUrl,
    };
}

export function buildAiForwardRequest<R extends ModelRole>(execution: AiExecution<R>, req: NextRequest, pathname: string): AiForwardRequest {
    if (execution.guestAuth) throw new Error('Guest AI requires a scoped generation endpoint.');
    const baseUrl = execution.transport === 'cloud' && execution.cloudApiBaseUrl ? execution.cloudApiBaseUrl : resolveRequestOrigin(req);

    return {
        url: new URL(pathname, baseUrl).toString(),
        headers: buildCloudForwardHeaders(req, baseUrl),
        signal: execution.transport === 'cloud' ? cloudRequestSignal(execution.consentSignal, req.signal) : req.signal,
        transport: execution.transport,
        forwardedModel: execution.forwardedModel,
    };
}

export function requireLocalAiModel<R extends ModelRole>(execution: AiExecution<R>) {
    assertAiExecutionTargetHasModel(execution);
    return execution.model;
}

export function resolveAiLanguageModelFromExecution<R extends ModelRole>(
    execution: AiExecution<R>,
    options: {
        req?: NextRequest | null;
        role: R;
        purpose?: ResolveAiExecutionOptions<R>['purpose'];
    },
): LanguageModel {
    if (execution.transport === 'cloud') {
        if (!options.req || !execution.cloudApiBaseUrl) {
            throw new Error('Cloud AI proxy is not available for this action context.');
        }

        const proxy = createDoryCloudProxyLanguageModel({
            baseUrl: execution.cloudApiBaseUrl,
            guestAuth: execution.guestAuth,
            consentSignal: execution.consentSignal,
            headers: execution.guestAuth ? undefined : buildCloudForwardHeaders(options.req, execution.cloudApiBaseUrl),
            model: execution.forwardedModel,
            workModelConfigId: execution.cloudWorkConfigId,
            role: options.role,
            traceSessionId: execution.traceIdentity?.sessionId,
            singleGeneration: options.purpose === 'memory-learning',
            get captureContent() {
                return execution.traceIdentity?.captureContent;
            },
        });
        return execution.guestAuth ? markGuestModel(proxy) : proxy;
    }

    return requireLocalAiModel(execution);
}

export async function resolveAiLanguageModel<R extends ModelRole>(options: ResolveAiExecutionOptions<R>): Promise<AiLanguageModelExecution<R>> {
    const execution = await resolveAiExecution({
        ...options,
        includeModel: true,
    });

    return {
        ...execution,
        model: resolveAiLanguageModelFromExecution(execution, {
            req: options.req,
            role: options.role,
            purpose: options.purpose,
        }),
    };
}

export async function resolveAiRouteProxy<R extends ModelRole>(
    options: ResolveAiExecutionOptions<R> & {
        req: NextRequest;
        proxy?: AiProxyOptions<R>;
    },
): Promise<AiRouteProxyResult<R>> {
    const execution = await resolveAiExecution(options);

    let proxiedResponse: Response | null = null;
    if (execution.transport === 'cloud' && options.proxy) {
        if (!execution.cloudApiBaseUrl) {
            proxiedResponse = new Response('CLOUD_API_NOT_CONFIGURED', {
                status: 500,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
        } else {
            const body = await resolveProxyBody(options.proxy, execution);
            proxiedResponse = await proxyCloudAiRoute(options.req, execution.cloudApiBaseUrl, options.proxy.pathname, {
                ...(body === undefined ? {} : { body }),
                guestAuth: execution.guestAuth,
                consentSignal: execution.consentSignal,
            });
        }
    }

    return {
        execution,
        proxiedResponse,
    };
}

export function isLocalMissingAiEnvError(error: unknown): boolean {
    return isMissingAiEnvError(error) && !USE_CLOUD_AI;
}
