import 'server-only';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

import { JsonToSseTransformStream } from 'ai';

import type { ModelRole } from '@/lib/ai/model/types';
import { resolveAiRouteExecution, requireLocalAiRouteModel, isLocalMissingAiEnvError } from '@/lib/ai/execution/route-dispatch';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';

export const runtime = 'nodejs';

export const POST = withOrganizationPermission('workspace.write', async ({ req, db, organizationId }) => {
    try {
        const body = (await req.json()) as {
            model?: string | null;
            workModelConfigId?: string;
            role?: ModelRole | null;
            callOptions?: Record<string, unknown>;
        };

        if (
            body.workModelConfigId !== undefined &&
            (typeof body.workModelConfigId !== 'string' || !body.workModelConfigId.startsWith('system/') || typeof body.model !== 'string' || !body.model || body.role !== 'chat')
        ) {
            return new Response('Invalid Work model selection.', { status: 400 });
        }
        const execution = await resolveAiRouteExecution({
            req,
            db,
            organizationId,
            role: body.role ?? 'chat',
            requestedModel: body.model ?? null,
            workModelConfigId: body.workModelConfigId,
            workModelId: body.workModelConfigId ? body.model : undefined,
            allowCloudProxy: false,
            includeModel: true,
        });
        const model = requireLocalAiRouteModel(execution);
        const result = await model.doStream({
            ...(body.callOptions ?? {}),
            abortSignal: req.signal,
        } as any);

        return new Response(result.stream.pipeThrough(new JsonToSseTransformStream()).pipeThrough(new TextEncoderStream()), {
            headers: {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
            },
        });
    } catch (error) {
        if (error instanceof DatabaseError) return new Response(error.message, { status: error.code });
        if (isLocalMissingAiEnvError(error)) {
            return new Response('MISSING_AI_ENV', {
                status: 500,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
        }

        console.error('[api/ai/model/stream] error:', error);
        const message = error instanceof Error ? error.message : 'Internal error';
        return new Response(message, {
            status: 500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
    }
});
