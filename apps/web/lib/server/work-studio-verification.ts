import { studioChange, type StudioChange } from '@dory/drivers/studio';
import type { StudioVerification } from '@dory/shared/types/work-write';
import { isStepCount, tool } from 'ai';
import { z } from 'zod';
import { runStudio } from './apps/work-studio';
import { ownerOf, writeAccess, type WriteContext } from './work-write-access';

const verdict = z.enum(['matched', 'mismatch', 'inconclusive']);
type Verdict = z.infer<typeof verdict>;
type Verify = (read: () => Promise<Verdict>) => Promise<{ answer: string; model: string }>;

// The model has exactly one zero-argument tool. Keep identifiers, row values and
// query text inside the trusted read; never pass chat history or a write grant.
async function review(ctx: WriteContext, input: StudioChange, affected: number, read: () => Promise<Verdict>, signal: AbortSignal) {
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
        prompt: JSON.stringify({ driver: input.driver, operation: input.operation, affected }),
        tools: {
            readBack: tool({
                description: 'Read the exact approved target and compare fields, or check that the deleted record is absent.',
                inputSchema: z.strictObject({}),
                execute: async () => {
                    const status = await read();
                    if (status === 'inconclusive') return { readCompleted: false };
                    return input.operation === 'delete' ? { readCompleted: true, recordAbsent: status === 'matched' } : { readCompleted: true, fieldsMatch: status === 'matched' };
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
            feature: 'work_studio_verification',
            provider: execution.providerKey,
            model: execution.modelName,
            gateway: execution.gateway,
        },
    });
    return { answer: result.text.trim().toLowerCase(), model: result.response.modelId || execution.modelName };
}

// Repeated model calls share one read. A model outage must neither hide a
// committed change nor turn a missing or contradictory read into success.
export async function verifyWithModel(read: () => Promise<Verdict>, verify: Verify): Promise<StudioVerification> {
    let pending: Promise<Verdict> | undefined;
    const once = () => (pending ??= read().catch(() => 'inconclusive' as const));
    const review = await verify(once).catch(() => undefined);
    const called = !!pending;
    const status = await once();
    return { status, ...(called && review?.answer === status && { model: review.model }) };
}

export async function verifyStudioWrite(ctx: WriteContext, requestId: string, revision: string, payload: unknown, affected: number): Promise<StudioVerification> {
    const input = studioChange.parse(payload);
    const signal = AbortSignal.any([ctx.req.signal, AbortSignal.timeout(45000)]);
    return verifyWithModel(
        async () => {
            signal.throwIfAborted();
            const current = await writeAccess(ctx, { expectedRevision: revision });
            const source = current.studios.find(s => s.id === input.connectionId && s.type === input.driver);
            if (!source || current.requestId !== requestId || current.state.mode !== 'ask' || current.state.revision !== revision) return 'inconclusive';
            const data = await runStudio(ctx.db, ownerOf(ctx), { kind: 'verify', source, input }, signal);
            return z.object({ verdict }).parse(data).verdict;
        },
        read => review(ctx, input, affected, read, AbortSignal.any([signal, AbortSignal.timeout(30000)])),
    );
}
