import type { ChatToolFailure } from './chat-tool-error';
import type { ChatProgressEntry } from './chat-progress';

export const CHAT_STAGES = ['reference', 'schema', 'query', 'output'] as const;
export type ChatStage = (typeof CHAT_STAGES)[number];
export const MAX_PROGRESS_PUBLICATIONS = 16;
export const MAX_ISSUE_RETRIES = 2;
export const MAX_TURN_RETRIES = 4;
export function isChatWriteTool(name: string) {
    return ['dory_write', 'workWrite', 'pluginWrite', 'workImport', 'dory_work_write', 'dory_plugin_write'].includes(name);
}

export type WriteOutcome = 'preflight' | 'pending' | 'unknown' | 'failed' | 'success';

/** Only an explicit pre-submit rejection may be repaired. Never guess from error text. */
export function chatWriteOutcome(name: string, result: unknown, invalidInput = false): WriteOutcome | undefined {
    if (!isChatWriteTool(name)) return;
    const raw = (result ?? {}) as Record<string, unknown>;
    const value = (raw.actionId === 'query.change' && raw.data ? raw.data : raw) as Record<string, unknown>;
    const error = (value.error ?? value) as Record<string, unknown>;
    if (
        invalidInput ||
        (name === 'dory_write' &&
            error.code === 'ACTION_INPUT_INVALID' &&
            error.retryable !== false &&
            (error.details as { retryable?: boolean } | undefined)?.retryable !== false) ||
        (value.status === 'denied' && value.retryable === true)
    )
        return 'preflight';
    const status = value.status === 'duplicate' ? value.originalStatus : value.status;
    if (status === 'pending') return 'pending';
    if (['denied', 'unsupported', 'rejected', 'expired', 'failed'].includes(String(status))) return 'failed';
    if (value.status === 'success' || (value.ok === true && value.status == null)) return 'success';
    return 'unknown';
}

type ActionIdentity = {
    toolCallId?: string;
    stepId?: number;
    retryOf?: string;
    operationTool?: string;
    // Hashed identifiers only. A correction may supply a missing field but cannot switch targets.
    target?: Record<string, string>;
};

export type CheckpointAction = ActionIdentity & {
    operationId?: string;
    inspectionOf?: string;
    writeOutcome?: WriteOutcome;
    receiptId?: string;
    id: string;
    toolName: string;
    state: 'running' | 'completed' | 'failed';
    result?: string;
    fingerprint?: string;
    epoch?: number;
    failure?: ChatToolFailure;
};
export type ChatCheckpoints = {
    revision: number;
    maxActions?: number;
    actionAttempts?: number;
    recoveryActions?: number;
    evidenceEpoch?: number;
    issueAttempts?: Record<string, number>;
    stage?: ChatStage;
    actions: CheckpointAction[];
    entries: ChatProgressEntry[];
    failures: number;
    attempts?: number;
    stopped?: boolean;
    publications: Record<string, { text: string; nextStage: ChatStage }>;
};
export type CheckpointCommand =
    | { kind: 'inspect' }
    | (ActionIdentity & { kind: 'reserve'; id: string; toolName: string; stage: ChatStage; fingerprint?: string })
    | { kind: 'settle'; id: string; failed: boolean; result: string; failure?: ChatToolFailure; writeOutcome?: WriteOutcome; receiptId?: string }
    | { kind: 'publish'; checkpointId: unknown; text: unknown; nextStage: unknown };

export function initialChatCheckpoints(): ChatCheckpoints {
    return { revision: 0, actions: [], entries: [], failures: 0, publications: {} };
}

/** Classify the underlying action too, so generic read/write cannot bypass checkpoints. */
export function chatToolStage(name: string, actionId?: string): ChatStage {
    const tool = actionId || name;
    if (/schema|Schema|connections|Connections|connection\.|database\.|table\./.test(tool)) return 'schema';
    if (tool === 'queryAttachment' || tool === 'dory_query_attachment') return 'query';
    if (/sql|Sql|query\./.test(tool)) return 'query';
    if (/asset|Artifact|artifacts|Attachment|attachment|knowledge|catalog\.|search_assets|read_asset/.test(tool)) return 'reference';
    return 'output';
}

export function checkpointView(state: ChatCheckpoints, requestId: string) {
    return {
        checkpointId: `${requestId}:${state.revision}`,
        stage: state.stage,
        remainingActions: Math.max(0, (state.maxActions ?? 24) - (state.actionAttempts ?? state.actions.length)),
        actions: state.actions,
        recoveryActions: state.recoveryActions ?? 0,
        businessActions: state.actionAttempts ?? state.actions.length,
        stopped: Boolean(state.stopped),
        publicationsRemaining: MAX_PROGRESS_PUBLICATIONS - state.revision,
    };
}

/** Pure transition; the database executes this under the current Work row lock. */
export type CheckpointResult = ReturnType<typeof checkpointView> & {
    control?: 'progress_required' | 'answer_required';
    reason?: string;
    accepted?: boolean;
    published?: boolean;
    duplicate?: boolean;
    output?: unknown;
};

export function applyCheckpointCommand(state: ChatCheckpoints, requestId: string, command: CheckpointCommand): CheckpointResult {
    const view = () => checkpointView(state, requestId);
    const stop = (reason: string): CheckpointResult => ({
        ...view(),
        control: 'answer_required',
        reason,
        // Only the final answer loses retry instructions. Keep the original failures for inspection and audit.
        actions: state.actions.map(action =>
            action.failure?.retryable
                ? { ...action, failure: { ...action.failure, retryable: false, recovery: 'Automatic retries have stopped for this turn. Explain what remains unfinished.' } }
                : action,
        ),
    });
    const receipt = (prior: CheckpointAction): CheckpointResult => ({
        duplicate: true,
        output: { status: 'duplicate', id: prior.receiptId, originalStatus: prior.writeOutcome ?? 'unknown', instruction: 'Check the existing Work receipt. Do not resubmit.' },
        ...view(),
    });
    if (command.kind === 'inspect') return view();
    if (command.kind === 'settle') {
        const action = state.actions.find(item => item.id === command.id);
        if (action?.state === 'running') {
            action.writeOutcome = command.writeOutcome;
            action.receiptId = command.receiptId;
            action.state = command.failed ? 'failed' : 'completed';
            action.result = command.result.slice(0, 6000);
            action.failure = command.failure;
            if (!command.failed) state.evidenceEpoch = (state.evidenceEpoch ?? 0) + 1;
            const entry = state.entries.find(item => item.id === command.id);
            if (entry) {
                entry.state = action.state;
                entry.revision++;
            }
        }
        return view();
    }
    if (command.kind === 'reserve') {
        if (state.stopped) return stop('Execution budget exhausted. Answer with verified results and unfinished steps.');
        const prior = state.actions.find(item => item.id === command.id);
        if (prior && isChatWriteTool(prior.toolName)) return receipt(prior);
        if (prior)
            return {
                duplicate: true,
                output: {
                    alreadyExecuted: true,
                    state: prior.state,
                    resultSummary: prior.result,
                    recovery: 'Read the existing result or report receipt; do not repeat this operation.',
                },
                ...view(),
            };
        state.actionAttempts = (state.actionAttempts ?? state.actions.length) + 1;
        if (state.actionAttempts > (state.maxActions ?? 24)) {
            state.stopped = true;
            return stop('Execution budget exhausted. Preserve completed work.');
        }
        const tool = command.operationTool ?? command.toolName;
        const sameTool = (item: CheckpointAction) => (item.operationTool ?? item.toolName) === tool;
        if (isChatWriteTool(command.toolName)) {
            const blocked = state.actions.find(
                item =>
                    isChatWriteTool(item.toolName) &&
                    (item.state === 'running' ||
                        (command.stepId !== undefined && command.stepId === item.stepId) ||
                        (item.state === 'failed' && item.writeOutcome !== 'preflight') ||
                        (item.state === 'completed' && sameTool(item) && command.fingerprint && item.fingerprint === command.fingerprint)),
            );
            if (blocked) {
                if (blocked.state !== 'running' && sameTool(blocked) && command.fingerprint && blocked.fingerprint === command.fingerprint) return receipt(blocked);
                return stop('A write is in progress, pending approval or unresolved. Check its receipt. Do not submit another write.');
            }
        }
        // A repeated identical failure is unsafe even if the client omitted its retry link.
        const identical = command.fingerprint && [...state.actions].reverse().find(item => sameTool(item) && item.fingerprint === command.fingerprint);
        if (identical && identical.state === 'failed' && !state.actions.some(item => item.inspectionOf === identical.id && item.state === 'completed'))
            return stop('The same call already failed. The unchanged request was blocked before execution. No further retry will run in this turn.');
        const source = command.retryOf && state.actions.find(item => item.id === command.retryOf || item.toolCallId === command.retryOf);
        // Inspections in prepareStep share the recovery context, but are separate operations.
        const repairDraft = source && source.toolName === 'createWorkReport' && tool === 'updateWorkReport';
        const failed = source && (sameTool(source) || repairDraft) ? source : undefined;
        if (command.retryOf && !failed && isChatWriteTool(command.toolName)) return stop('A write retry must refer to its original failed operation.');
        if (failed) {
            if (failed.state !== 'failed' || state.actions.some(item => item.retryOf === failed.id)) return stop('This retry has already been handled.');
            if (failed.failure && !failed.failure.retryable) return stop(failed.failure.recovery);
            if (Object.entries(failed.target ?? {}).some(([key, value]) => value !== command.target?.[key]))
                return stop('A retry cannot switch its target. Preserve the same source and requested operation.');
            const issue = failed.operationId ?? failed.id;
            state.issueAttempts ??= {};
            if ((state.issueAttempts[issue] ?? 0) >= MAX_ISSUE_RETRIES) return stop('Recovery limit reached for this issue. Explain the unfinished step and preserve results.');
            if ((state.recoveryActions ?? 0) >= MAX_TURN_RETRIES) return stop('Turn recovery limit reached. Explain unfinished work.');
            state.issueAttempts[issue] = (state.issueAttempts[issue] ?? 0) + 1;
            state.recoveryActions = (state.recoveryActions ?? 0) + 1;
        }
        state.stage = command.stage;
        state.actions.push({
            id: command.id,
            toolName: command.toolName,
            toolCallId: command.toolCallId,
            stepId: command.stepId,
            operationTool: command.operationTool,
            target: command.target,
            operationId: failed?.operationId ?? failed?.id ?? command.id,
            retryOf: failed?.id,
            inspectionOf: source && !failed && source.state === 'failed' ? source.id : undefined,
            state: 'running',
            fingerprint: command.fingerprint,
            epoch: state.evidenceEpoch ?? 0,
        });
        state.entries.push({ id: command.id, eventId: command.id, sequence: state.entries.length, revision: 0, kind: 'tool', toolName: command.toolName, state: 'running' });
        return { accepted: true, ...view() };
    }
    // Compatibility: progress is explanatory, never an execution prerequisite.
    const text = typeof command.text === 'string' ? command.text.trim() : '';
    const key = typeof command.checkpointId === 'string' ? command.checkpointId : '';
    if (key && Object.hasOwn(state.publications, key)) return { published: true, duplicate: true, ...view() };
    if (!text || text.length > 2000 || state.revision >= MAX_PROGRESS_PUBLICATIONS) return { published: false, ...view() };
    const id = `${requestId}:${state.revision}`;
    state.publications[key || id] = { text, nextStage: CHAT_STAGES.includes(command.nextStage as ChatStage) ? (command.nextStage as ChatStage) : (state.stage ?? 'reference') };
    state.entries.push({
        id: `checkpoint:${id}`,
        sequence: state.entries.length,
        revision: 0,
        kind: 'text',
        phase: 'commentary',
        text,
        coveredActionIds: state.actions.filter(action => action.state !== 'running').map(action => action.id),
    });
    state.revision++;
    return { published: true, ...view() };
}
