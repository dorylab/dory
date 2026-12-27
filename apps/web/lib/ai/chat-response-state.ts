import { canonicalChatToolName } from '@/lib/agent-runs/chat-tool-activity';
import { chatToolFailure } from '@dory/shared/types/chat-tool-error';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import { chatWriteOutcome, isChatWriteTool, type CheckpointAction } from '@dory/shared/types/chat-checkpoints';
import type { UIMessage } from 'ai';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function getAssistantResponseError(message: UIMessage): string | undefined {
    const error = asRecord(message.metadata)?.responseError;
    return typeof error === 'string' && error.trim() ? error : undefined;
}

// The stream may have emitted a start event before rejecting the model.
// Only undo our own optimistic turn, never a partial answer or loaded history.
export function discardRejectedChatTurn(messages: UIMessage[], messageId: string): UIMessage[] {
    const latest = messages.at(-1);
    const index = latest?.role === 'assistant' && !latest.parts.length ? messages.length - 2 : messages.length - 1;
    return messages[index]?.role === 'user' && messages[index].id === messageId ? messages.slice(0, index) : messages;
}

export function getReportSaveError(message: UIMessage): string | undefined {
    const save = asRecord(asRecord(message.metadata)?.reportSave);
    if (save?.status === 'failed') return typeof save.error === 'string' && save.error.trim() ? save.error : 'The report was not saved.';
    // Older report failures were stored as response errors even when the answer exists.
    const reason = getAssistantResponseError(message);
    return reason && /^(Create and save the requested report before completing|The report is still a draft\.)/.test(reason) ? reason : undefined;
}

export function buildChatResponseMetadata(metadata: unknown, finishReason: string | undefined, responseError: string | null) {
    return {
        ...asRecord(metadata),
        finishReason: responseError ? 'error' : (finishReason ?? null),
        ...(responseError ? { responseError } : {}),
    };
}

export function interruptionCode(reason?: string, blockedToolCall = false) {
    if (blockedToolCall) return 'TEXT_TOOL_CALL';
    if (reason === 'length') return 'RESPONSE_TRUNCATED';
    if (reason === 'content-filter') return 'CONTENT_FILTERED';
    if (reason === 'interrupted' || reason === 'unknown' || reason === 'other') return 'EXECUTION_INTERRUPTED';
    return undefined;
}

export function applyChatInterruption(completion: ChatCompletion, code?: string): ChatCompletion {
    if (!code || completion.status === 'aborted') return completion;
    return {
        ...completion,
        status: completion.status === 'completed' ? 'partial' : completion.status,
        unfinished: [...new Set([...completion.unfinished, code])],
        canContinue: code !== 'CONTENT_FILTERED' && (completion.status === 'completed' || completion.canContinue) && !completion.completed.some(isChatWriteTool),
    };
}

export function buildChatCompletionMetadata(options: {
    message: UIMessage;
    finishReason?: string;
    responseError: string | null;
    progressError: string | null;
    isAborted: boolean;
    blockedToolCall?: boolean;
}) {
    const { message, finishReason, isAborted } = options;
    // A text fallback does not recover a turn whose tools were forcibly stopped.
    const interruption = isAborted ? undefined : interruptionCode(finishReason, options.blockedToolCall);
    const error = options.progressError ?? (finishReason !== 'error' && hasUsableAssistantResponse(message) ? null : options.responseError);
    return {
        ...buildChatResponseMetadata(message.metadata, finishReason, error),
        ...(interruption && { interruption }),
        responseStatus: isAborted
            ? 'aborted'
            : interruption
              ? hasUsableAssistantResponse(message)
                  ? 'partial'
                  : 'failed'
              : finishReason === 'error' || error
                ? 'failed'
                : 'completed',
    };
}

export function hasUsableAssistantResponse(message: UIMessage): boolean {
    const metadata = asRecord(message.metadata);
    if (metadata?.interruption || interruptionCode(String(metadata?.finishReason)) || ['aborted', 'failed', 'partial'].includes(String(metadata?.responseStatus))) return false;
    if (message.role !== 'assistant' || getAssistantResponseError(message) || asRecord(message.metadata)?.finishReason === 'error') return false;
    return (message.parts ?? []).some(part => {
        const value = asRecord(part);
        if (!value) return false;
        if (value.type === 'text') return typeof value.text === 'string' && Boolean(value.text.trim());
        const output = value.output ?? value.result;
        const isToolOutput = value.state === 'output-available' || value.type === 'tool-result' || value.type === 'tool_result';
        return isToolOutput && output != null && asRecord(output)?.ok !== false;
    });
}

export function hasLaterAssistantResponse(messages: UIMessage[], messageIndex: number, status: string): boolean {
    return messages.some((message, index) => {
        if (index <= messageIndex) return false;
        if (index === messages.length - 1 && status !== 'ready') return false;
        return hasUsableAssistantResponse(message);
    });
}

export function getChatCompletion(message: { metadata?: unknown }): ChatCompletion | undefined {
    const value = asRecord(asRecord(message.metadata)?.completion);
    if (!value || !['completed', 'partial', 'failed', 'aborted'].includes(String(value.status)) || !Array.isArray(value.completed) || !Array.isArray(value.unfinished))
        return undefined;
    return value as ChatCompletion;
}

export function summarizeChatCompletion(input: {
    message: UIMessage;
    actions: CheckpointAction[];
    aborted: boolean;
    error?: string | null;
    failed?: boolean;
    report?: ChatCompletion['report'];
    chartRequired?: boolean;
    approvalPending?: boolean;
}): ChatCompletion {
    const actions: CheckpointAction[] = input.actions.map(action => {
        const toolName = canonicalChatToolName(action.toolName);
        if (!isChatWriteTool(toolName) || action.writeOutcome) return { ...action, toolName };
        // Legacy pending/duplicate writes were recorded as completed. Never infer success without a receipt.
        let result: unknown;
        try {
            result = JSON.parse(action.result ?? 'null');
        } catch {
            // Older summaries may have been truncated.
        }
        const writeOutcome = chatWriteOutcome(toolName, result);
        return { ...action, toolName, writeOutcome, state: writeOutcome === 'success' ? action.state : 'failed' };
    });
    const recordedCalls = new Set(actions.map(action => action.toolCallId).filter(Boolean));
    const recordedEvents = new Set(actions.map(action => action.id));
    // Include failures before reservation. A different call to the same tool is not evidence of a repair.
    for (const part of input.message.parts) {
        const value = asRecord(part);
        if (!value || typeof value.type !== 'string' || !(value.type.startsWith('tool-') || value.type === 'dynamic-tool')) continue;
        const name = canonicalChatToolName(String(value.toolName ?? value.type.slice(5)));
        const toolCallId = String(value.toolCallId);
        const output = asRecord(value.output);
        if (name === 'publishProgress' || recordedCalls.has(toolCallId) || recordedEvents.has(String(output?.activityEventId)) || output?.control) continue;
        if (name === 'dory_write' && ['list', 'catalog', 'describe'].includes(String(asRecord(value.input)?.operation))) continue;
        const writeOutcome = chatWriteOutcome(name, output);
        const failed = value.state === 'output-error' || value.state === 'output-denied' || output?.ok === false || Boolean(writeOutcome && writeOutcome !== 'success');
        if (failed || value.state === 'output-available')
            actions.push({
                id: toolCallId,
                toolName: name,
                state: failed ? 'failed' : 'completed',
                writeOutcome,
                failure: failed ? chatToolFailure(value.state === 'output-denied' ? 'Access denied' : (value.errorText ?? output?.error), name) : undefined,
            });
    }
    const completed = [...new Set(actions.filter(action => action.state === 'completed').map(action => action.toolName))];
    const reportProduced = input.report?.saved || input.report?.pendingReview;
    const byId = new Map(actions.map(action => [action.id, action]));
    const repaired = new Set<string>();
    for (const success of actions) {
        const submitted = success.writeOutcome === 'pending' && !!success.receiptId;
        if (success.state !== 'completed' && !submitted) continue;
        let prior = success.retryOf && byId.get(success.retryOf);
        while (prior && prior.state === 'failed' && !repaired.has(prior.id)) {
            // A confirmed submission resolves only its linked argument validation failures.
            // The pending operation itself still needs the user's decision.
            if (submitted && prior.writeOutcome !== 'preflight') break;
            const correctedDraft = prior.toolName === 'createWorkReport' && success.toolName === 'updateWorkReport' && reportProduced;
            if (prior.toolName !== success.toolName && !correctedDraft) break;
            if (success.operationId && success.operationId !== (prior.operationId ?? prior.id)) break;
            repaired.add(prior.id);
            prior = prior.retryOf && byId.get(prior.retryOf);
        }
    }
    const unfinished: string[] = actions
        .filter(
            action =>
                action.state !== 'completed' &&
                !repaired.has(action.id) &&
                !(
                    reportProduced &&
                    (['createWorkReport', 'updateWorkReport', 'finishAnalysis'].includes(action.toolName) || (input.chartRequired && action.toolName === 'chartBuilder'))
                ),
        )
        .map(action =>
            action.writeOutcome === 'pending' ? 'APPROVAL_PENDING' : action.writeOutcome === 'unknown' ? 'WRITE_UNCONFIRMED' : (action.failure?.code ?? 'TOOL_FAILED'),
        );
    // Local providers may return just the answer. Keep a verified pending receipt even without an SDK tool part.
    if (input.approvalPending) unfinished.push('APPROVAL_PENDING');
    if (input.report && !reportProduced) unfinished.push('REPORT_NOT_SAVED');
    if (input.chartRequired && !reportProduced && !completed.includes('chartBuilder')) unfinished.push('CHART_NOT_CREATED');
    if (input.failed || input.error) unfinished.push('EXECUTION_INTERRUPTED');
    const hasContent =
        input.message.parts.some(part => part.type === 'text' && part.text.trim()) || completed.length > 0 || reportProduced || unfinished.includes('APPROVAL_PENDING');
    const status = input.aborted ? 'aborted' : unfinished.length ? (hasContent ? 'partial' : 'failed') : hasContent ? 'completed' : 'failed';
    return {
        status,
        completed,
        unfinished: [...new Set(unfinished)],
        report: input.report,
        canContinue:
            status !== 'completed' &&
            !unfinished.includes('APPROVAL_PENDING') &&
            !unfinished.includes('ACCESS_DENIED') &&
            !actions.some(action => isChatWriteTool(action.toolName)),
    };
}

/** Resume the root user request even after multiple interrupted continuation turns. */
export function getChatResumeRequest<T extends { id: string; role: string; metadata?: unknown }>(messages: T[], responseId: string) {
    const response = messages.find(message => message.id === responseId && message.role === 'assistant');
    if (!response || !getChatCompletion(response)?.canContinue) return null;
    const metadata = asRecord(response.metadata);
    const userMessageId = metadata?.resumeUserMessageId ?? metadata?.userMessageId;
    return messages.find(message => message.role === 'user' && message.id === userMessageId) ?? null;
}

// A retry can fail before touching the report, leaving an empty documentId on
// its receipt. Only follow prior attempts of this exact user message.
export function getResumeReportId(history: { id: string; role: string; metadata?: unknown }[], responseId: string, userMessageId: string) {
    const index = history.findIndex(message => message.role === 'assistant' && message.id === responseId);
    for (let i = index; i >= 0; i--) {
        const message = history[i];
        if (message.role !== 'assistant') continue;
        const metadata = asRecord(message.metadata);
        if ((metadata?.resumeUserMessageId ?? metadata?.userMessageId) !== userMessageId) continue;
        const report = asRecord(asRecord(metadata?.completion)?.report);
        if (typeof report?.documentId === 'string' && report.documentId) return report.documentId;
    }
    return null;
}
