import 'server-only';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

import { modelErrorResponse } from '@/lib/ai/model-errors';
import type { ModelRole } from '@/lib/ai/model/types';
import { resolveAiRouteExecution, requireLocalAiRouteModel, isLocalMissingAiEnvError } from '@/lib/ai/execution/route-dispatch';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

import { desktopTraceIdentity } from '@/lib/ai/langfuse';
import { hostedAiRoute } from '@/lib/ai/guest-hosted';
export const runtime = 'nodejs';

const regular = withOrganizationPermission('work.write', async ({ req, db, organizationId, userId, session }) => {
    try {
        const body = (await req.json()) as {
            model?: string | null;
            traceSessionId?: unknown;
            workModelConfigId?: string;
            role?: ModelRole | null;
            callOptions?: Record<string, unknown>;
            privateCallOptions?: Record<string, unknown>;
            singleGeneration?: boolean;
        };

        if (
            body.workModelConfigId !== undefined &&
            (typeof body.workModelConfigId !== 'string' || !body.workModelConfigId.startsWith('system/') || typeof body.model !== 'string' || !body.model || body.role !== 'chat')
        ) {
            return new Response('Invalid Work model selection.', { status: 400 });
        }
        const identity = desktopTraceIdentity(userId, body.traceSessionId, session?.session?.id);
        if (body.privateCallOptions) identity.captureContent = false;
        const execution = await resolveAiRouteExecution({
            req,
            db,
            organizationId,
            traceIdentity: identity,
            role: body.role ?? 'chat',
            requestedModel: body.model ?? null,
            workModelConfigId: body.workModelConfigId,
            workModelId: body.workModelConfigId ? body.model : undefined,
            allowCloudProxy: false,
            includeModel: true,
        });
        const model = requireLocalAiRouteModel(execution);
        if (body.singleGeneration && isLocalAiAgentProvider(model.provider)) return new Response('MEMORY_LEARNING_UNSUPPORTED_PROVIDER', { status: 409 });
        if (body.privateCallOptions && execution.supportsPrivateContext === false) return new Response('Private context unavailable.', { status: 409 });
        const result = await model.doGenerate({
            ...(body.privateCallOptions ?? body.callOptions ?? {}),
            abortSignal: req.signal,
        } as any);

        return Response.json(result);
    } catch (error) {
        if (error instanceof DatabaseError) return new Response(error.message, { status: error.code });
        if (isLocalMissingAiEnvError(error)) {
            return new Response('MISSING_AI_ENV', {
                status: 500,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
        }

        return modelErrorResponse(error);
    }
});

export const POST = hostedAiRoute('generate', regular);
