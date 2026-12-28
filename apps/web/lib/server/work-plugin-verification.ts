import type { WorkVerificationResult } from '@getdory/app-protocol';
import type { WorkVerification } from '@dory/shared/types/work-write';
import { isStepCount, tool, type UIMessage } from 'ai';
import { z } from 'zod';
import { ownerOf, type WriteContext } from './work-write-access';

type Verdict = WorkVerificationResult['verdict'];
type Verify = (read: () => Promise<Verdict>) => Promise<{ answer: string; model: string }>;

// The model has exactly one zero-argument tool. Keep identifiers, row values and
// query text inside the trusted read; never pass chat history or a write grant.
async function review(ctx: WriteContext, operation: string, affected: number, read: () => Promise<Verdict>, signal: AbortSignal) {
    const session = await ctx.db.chat.readSession(ownerOf(ctx));
    if (!session || session.archivedAt || session.type !== 'global' || session.userId !== ctx.userId) throw Error('Work unavailable');
    const { resolveAiLanguageModel } = await import('@/lib/ai/execution/resolver');
    const { generateText } = await import('@/lib/ai/gateway');
    const execution = await resolveAiLanguageModel({
        db: ctx.db,
        req: ctx.req,
        role: 'chat',
        organizationId: ctx.organizationId,
        traceIdentity: { userId: ctx.userId, sessionId: ctx.sessionId },
        workModelConfigId: session.settings?.workModelConfigId ?? null,
        workModelId: session.settings?.workModelId,
    });
    const result = await generateText({
        model: execution.model,
        instructions:
            'Verify one completed database change. Call readBack once. Based only on its evidence, reply with exactly matched, mismatch or inconclusive. For delete require recordAbsent, otherwise require fieldsMatch. If readCompleted is false return inconclusive. A zero affected count can be a no-op. Never request another write.',
        prompt: JSON.stringify({ operation, affected }),
        tools: {
            readBack: tool({
                description: 'Read the exact approved target and compare fields, or check that the deleted record is absent.',
                inputSchema: z.strictObject({}),
                execute: async () => {
                    const status = await read();
                    if (status === 'inconclusive') return { readCompleted: false };
                    return operation === 'delete' ? { readCompleted: true, recordAbsent: status === 'matched' } : { readCompleted: true, fieldsMatch: status === 'matched' };
                },
            }),
        },
        prepareStep: ({ stepNumber }) => ({ toolChoice: stepNumber === 0 ? ('required' as const) : ('none' as const) }),
        stopWhen: isStepCount(2),
        maxOutputTokens: 512,
        maxRetries: 0,
        abortSignal: signal,
        context: {
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            feature: 'work_plugin_verification',
            provider: execution.providerKey,
            model: execution.modelName,
            gateway: execution.gateway,
        },
    });
    return { answer: result.text.trim().toLowerCase(), model: result.response.modelId || execution.modelName };
}

// Repeated model calls share one read. A model outage must neither hide a
// committed change nor turn a missing or contradictory read into success.
export async function verifyWithModel(read: () => Promise<Verdict>, verify: Verify): Promise<WorkVerification> {
    let pending: Promise<Verdict> | undefined;
    const once = () => (pending ??= read().catch(() => 'inconclusive' as const));
    const review = await verify(once).catch(() => undefined);
    const called = !!pending;
    const status = await once();
    return { status, ...(called && review?.answer === status && { model: review.model }) };
}

export async function verifyPluginWrite(ctx: WriteContext, method: string, affected: number, read: (signal: AbortSignal) => Promise<Verdict>) {
    const operation = method.slice('workWrite_'.length);
    const signal = AbortSignal.any([ctx.req.signal, AbortSignal.timeout(45000)]);
    return verifyWithModel(
        () => read(signal),
        once => review(ctx, operation, affected, once, AbortSignal.any([signal, AbortSignal.timeout(30000)])),
    );
}

// Only enrich tool results present in the permitted history of this conversation.
export async function withPluginOutcomes(ctx: WriteContext, messages: UIMessage[], connectionIds: string[]) {
    const proposals = messages.map(message =>
        message.role !== 'assistant'
            ? []
            : message.parts.flatMap(part => {
                  if (part.type !== 'tool-pluginWrite' && !(part.type === 'dynamic-tool' && part.toolName === 'pluginWrite')) return [];
                  if (!('output' in part)) return [];
                  const result = z.object({ id: z.string().max(160), status: z.literal('pending') }).safeParse(part.output);
                  return result.success ? [result.data.id] : [];
              }),
    );
    const ids = [...new Set(proposals.flat())].slice(-100);
    if (!ids.length) return messages;
    const rows = await ctx.db.chat.writes.pluginOutcomes(ownerOf(ctx), ids);
    const saved = new Map(rows.filter(row => connectionIds.includes(row.connectionId)).map(row => [row.id, row]));
    return messages.map((message, index) => {
        const results = proposals[index].flatMap(id => {
            const row = saved.get(id);
            const step = row?.steps[0];
            if (!row || step?.kind !== 'plugin' || step.status !== 'success') return [];
            const status = step.verification?.status;
            return [{ id, affected: step.affected, verification: status === 'checking' && Date.now() - row.updatedAt.getTime() > 60000 ? 'inconclusive' : status }];
        });
        if (!results.length) return message;
        return {
            ...message,
            parts: [...message.parts, { type: 'text' as const, text: 'Subsequent approval results. These writes completed. Do not repeat them. ' + JSON.stringify(results) }],
        };
    });
}
