import 'server-only';
import { isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import type { NextRequest } from 'next/server';
import { createIdGenerator, createUIMessageStreamResponse, isStepCount, JsonToSseTransformStream, streamText, toUIMessageStream, type ModelMessage } from 'ai';
import { z } from 'zod';
import { resolvedRequestIdentity } from '@/lib/auth/session';
import { safeModelStream } from './agents/model-stream';
import { buildCloudToolSet } from './cloud-tools';
import { createGuestModel, guestCallOptions } from './guest-model';
import { GuestTrialError, guestTrialErrorResponse, resolveGuestTrial } from './guest-trial';
import { desktopTraceIdentity, withHostedAiTracing } from './langfuse';
import { getChatModel } from './model/providers';
import { resolveModelName } from './model/presets';
import { generateGuestWorkspaceAnalysis, workspaceAnalysisRequest } from './workspace-analysis';

const roleSchema = z.enum(['chat', 'action', 'explain', 'summarize', 'title', 'column_tagging', 'schema_explanation', 'table_summary']);
const invalid = () => new Response('Invalid guest AI request.', { status: 400 });
const streamHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' };
async function readInput(req: NextRequest) {
    const reader = req.body?.getReader();
    if (!reader) return null;
    const data: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) {
            await reader.cancel();
            throw new GuestTrialError('AI_GUEST_INPUT_TOO_LARGE');
        }
        data.push(value);
    }
    try {
        return JSON.parse(Buffer.concat(data).toString('utf8'));
    } catch {
        return null;
    }
}

// A trial identity grants access only to these generation operations. Never construct
// a user session, billing organization, database tool or action context from a trial token.
export function hostedAiRoute(mode: 'generate' | 'stream' | 'chat' | 'analysis', regular: (req: NextRequest) => Promise<Response>) {
    return async (req: NextRequest) => {
        try {
            const trial = await resolveGuestTrial(req);
            if (!trial) return regular(req);
            const body = await readInput(req);
            if (!body || typeof body !== 'object') return invalid();
            const identity = desktopTraceIdentity(trial.userId ?? 'guest:' + trial.subject, body.traceSessionId, resolvedRequestIdentity(req)?.sessionId);
            if ((mode === 'generate' || mode === 'stream') && body.privateCallOptions) {
                identity.captureContent = false;
                body.callOptions = body.privateCallOptions;
            }
            if (mode === 'analysis') {
                const input = workspaceAnalysisRequest.safeParse(body);
                if (!input.success) return invalid();
                return Response.json({ text: await generateGuestWorkspaceAnalysis(input.data, trial, req.signal, identity) });
            }
            const role = roleSchema.safeParse(mode === 'chat' ? 'chat' : (body.role ?? 'chat'));
            if (!role.success) return invalid();
            const target = getChatModel(resolveModelName(role.data));
            if (body.singleGeneration && isLocalAiAgentProvider(target.provider)) return new Response('MEMORY_LEARNING_UNSUPPORTED_PROVIDER', { status: 409 });
            const model = createGuestModel(trial, withHostedAiTracing(target, 'global', role.data, identity));
            if (mode === 'chat') {
                if (!Array.isArray(body.messages)) return invalid();
                const result = streamText({
                    model,
                    instructions: body.instructions ?? body.system ?? '',
                    messages: body.messages as ModelMessage[],
                    tools: buildCloudToolSet(body.tools),
                    toolChoice: body.toolChoice === 'none' ? 'none' : 'auto',
                    stopWhen: isStepCount(1),
                    abortSignal: req.signal,
                    ...guestCallOptions,
                    onError: () => {},
                });
                return createUIMessageStreamResponse({
                    stream: toUIMessageStream({
                        stream: result.stream,
                        generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
                        onError: error => (error instanceof Error && error.message.startsWith('AI_GUEST_') ? error.message : 'AI_GUEST_UNAVAILABLE'),
                    }),
                });
            }
            if (!Array.isArray(body.callOptions?.prompt)) return invalid();
            const call = { ...body.callOptions, abortSignal: req.signal };
            if (mode === 'generate') return Response.json(await model.doGenerate(call));
            const { stream } = await model.doStream(call);
            return new Response(safeModelStream(stream).pipeThrough(new JsonToSseTransformStream()).pipeThrough(new TextEncoderStream()), { headers: streamHeaders });
        } catch (error) {
            return guestTrialErrorResponse(error) ?? new Response('AI_GUEST_UNAVAILABLE', { status: 503, headers: { 'x-dory-model-error-code': 'AI_GUEST_UNAVAILABLE' } });
        }
    };
}
