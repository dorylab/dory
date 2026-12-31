import { canonicalChatToolName } from '@/lib/agent-runs/chat-tool-activity';
import { record } from '@/lib/agent-runs/sql-result';
import type { DBService } from '@dory/database';
import { createHash } from 'node:crypto';
import { chatToolFailure } from '@dory/shared/types/chat-tool-error';
import { CHAT_STAGES, chatToolStage, chatWriteOutcome, isChatWriteTool, type CheckpointCommand } from '@dory/shared/types/chat-checkpoints';
import { z } from 'zod';

export const publishProgressSchema = z.object({
    checkpointId: z.string(),
    text: z
        .string()
        .describe(
            'Public progress in the response language of this conversation: actual findings and limitations, their relevance, and the next step. Usually 1–3 sentences; no private reasoning.',
        ),
    nextStage: z.enum(CHAT_STAGES),
});
export const CHAT_CHECKPOINT_INSTRUCTIONS = `The server manages tool stages and execution budgets. publishProgress is optional: give a short factual update when the task meaningfully changes, in the user's language, without repeating it in chat. Progress text never unlocks tools. Never invent findings or expose private reasoning. Read attachments and use queryAttachment for full-data attachment statistics; do not switch to unrelated databases. Use explicit database identity for database SQL. Tool errors include a recovery action: repair the source/fields or read the latest report before retrying. If argument validation failed before execution, use the tool schema or action describe to correct the identified fields and retry. When using MCP, pass the failed activityEventId as retryOf when correcting that operation. Never repeat unchanged failed calls or resubmit pending, partially committed or unconfirmed writes. At most two retries per issue and four retries of failed tools per turn; successful inspection steps consume the overall execution budget, not the retry budget. answer_required means stop the affected work, preserve verified results, explain unfinished steps and answer. Do not claim a chart or report was saved without a successful result.`;

export function chatActionFingerprint(input: unknown): string {
    const stable = (value: unknown): unknown =>
        Array.isArray(value)
            ? value.map(stable)
            : value && typeof value === 'object'
              ? Object.fromEntries(
                    Object.entries(value)
                        .sort(([a], [b]) => a.localeCompare(b))
                        .map(([key, item]) => [key, stable(item)]),
                )
              : value;
    return createHash('sha256')
        .update(JSON.stringify(stable(input ?? null)))
        .digest('hex');
}

export function chatActionId(workId: string, requestId: string, toolCallId: string) {
    return `action_${chatActionFingerprint([workId, requestId, toolCallId]).slice(0, 32)}`;
}

type Owner = { organizationId: string; userId: string; workId: string; requestId: string };
export const isCheckpointControl = (output: unknown): output is Record<string, unknown> & { control: string } =>
    Boolean(output && typeof output === 'object' && 'control' in output);

// Write tools can report a terminal failure without throwing or setting ok.
export function chatActionFailed(result: unknown, toolName: string) {
    const write = chatWriteOutcome(toolName, result);
    return write ? write !== 'success' : record(result).ok === false;
}

function retryTarget(input: unknown) {
    if (typeof input === 'string') {
        // SDK schema validation may fail even when the JSON and its target are available.
        try {
            input = JSON.parse(input);
        } catch {
            return {};
        }
    }
    const raw = record(input);
    const scope = { ...raw, ...record(raw.input) };
    const target: Record<string, string> = {};
    for (const key of ['actionId', 'connectionId', 'database', 'identityId', 'documentId', 'attachmentId', 'attachmentIds', 'method', 'table', 'operation', 'targetTabId', 'ref']) {
        if (scope[key] != null && (typeof scope[key] !== 'string' || scope[key].trim())) target[key] = chatActionFingerprint(scope[key]);
    }
    return target;
}

async function currentReceipt(db: DBService, owner: Owner, id: string, action: unknown) {
    const work = await db.works.assertChatTurn(owner);
    const sessionId = work.metadata?.chatId;
    if (typeof sessionId !== 'string') return;
    const session = { organizationId: owner.organizationId, userId: owner.userId, sessionId };
    const grant = await db.chat.writes.session(session);
    if (!grant || grant.requestId !== owner.requestId) return;
    const rows = action && action !== 'query.change' ? await db.chat.actions.list(session) : await db.chat.writes.list(session, grant.revision);
    return rows.find(row => row.id === id && row.requestId === owner.requestId)?.status;
}

export function chatCheckpoints(db: DBService, owner: Owner) {
    const mutate = (command: CheckpointCommand) => db.works.chatCheckpoint({ ...owner, command });
    return {
        inspect: () => mutate({ kind: 'inspect' }),
        publish: (input: Record<string, unknown>) => mutate({ kind: 'publish', checkpointId: input.checkpointId, text: input.text, nextStage: input.nextStage }),
        reserve: async (id: string, toolName: string, input?: unknown, toolCallId?: string, retryOf?: string, stepId?: number) => {
            const action = record(input).actionId;
            const admission = await mutate({
                kind: 'reserve',
                id,
                toolName,
                toolCallId,
                retryOf,
                stepId,
                operationTool: canonicalChatToolName(toolName),
                target: retryTarget(input),
                stage: chatToolStage(toolName, typeof action === 'string' ? action : undefined),
                fingerprint: chatActionFingerprint(input),
            });
            if (admission?.duplicate && isChatWriteTool(toolName)) {
                const output = record(admission.output);
                if (typeof output.id === 'string') {
                    const status = await currentReceipt(db, owner, output.id, action);
                    if (status) return { ...admission, output: { ...output, originalStatus: status } };
                }
            }
            return admission;
        },
        settle: (id: string, result: unknown, failed = false, toolName = 'tool', invalidInput = false) => {
            const writeOutcome = chatWriteOutcome(toolName, result, invalidInput);
            const value = record(result);
            const output = value.actionId === 'query.change' ? record(value.data) : value;
            const error = writeOutcome === 'preflight' ? { code: 'INVALID_INPUT', message: 'Invalid input. Nothing submitted.' } : (output.error ?? result);
            const failure = failed ? chatToolFailure(error, toolName) : undefined;
            if (failure && writeOutcome && writeOutcome !== 'preflight') failure.retryable = false;
            return mutate({
                kind: 'settle',
                id,
                failed,
                failure,
                writeOutcome,
                receiptId: writeOutcome && typeof output.id === 'string' ? output.id : undefined,
                result: JSON.stringify(result, (_key, value) => (typeof value === 'bigint' ? String(value) : value)) ?? '',
            });
        },
    };
}

/** SDK tools and turn-bound MCP writes share the same work-row reservation. */
export async function runChatStageAction<T>(
    options: Owner & { db: DBService; toolName: string; toolCallId: string; retryOf?: string; stepId?: number; invalidInput?: boolean; input?: unknown },
    run: () => Promise<T>,
) {
    const checkpoint = chatCheckpoints(options.db, options);
    const eventId = chatActionId(options.workId, options.requestId, options.toolCallId);
    const admission = await checkpoint.reserve(eventId, options.toolName, options.input, options.toolCallId, options.retryOf, options.stepId);
    if (!admission && isChatWriteTool(options.toolName)) throw new Error('An active Work checkpoint is required for changes.');
    if (isCheckpointControl(admission)) return admission;
    if (admission?.duplicate) return admission.output;
    const event = { ...options, eventId, inputSummary: { requestId: options.requestId, toolCallId: options.toolCallId, activitySource: 'tool' } };
    try {
        if (admission) await options.db.works.recordEvent({ ...event, status: 'running' });
        const output = await run();
        if (admission) {
            const failed = chatActionFailed(output, options.toolName);
            await options.db.works.recordEvent({ ...event, status: failed ? 'error' : 'success' });
            await checkpoint.settle(eventId, output, failed, options.toolName);
        }
        return output;
    } catch (error) {
        if (admission) {
            const message = error instanceof Error ? error.message : String(error);
            await options.db.works.recordEvent({ ...event, status: 'error', errorMessage: message });
            await checkpoint.settle(eventId, error, true, options.toolName, options.invalidInput);
        }
        throw new Error(JSON.stringify(chatToolFailure(error, options.toolName)), { cause: error });
    }
}
