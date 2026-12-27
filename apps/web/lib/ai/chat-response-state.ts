import { canonicalChatToolName } from '@/lib/agent-runs/chat-tool-activity';
import { chatToolFailure } from '@dory/shared/types/chat-tool-error';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import type { CheckpointAction } from '@dory/shared/types/chat-checkpoints';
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

export function buildChatCompletionMetadata(options: {
    message: UIMessage;
    finishReason?: string;
    responseError: string | null;
    progressError: string | null;
    isAborted: boolean;
}) {
    const { message, finishReason, isAborted } = options;
    // A text fallback does not recover a turn whose tools were forcibly stopped.
    const error = options.progressError ?? (finishReason !== 'error' && hasUsableAssistantResponse(message) ? null : options.responseError);
    return {
        ...buildChatResponseMetadata(message.metadata, finishReason, error),
        responseStatus: isAborted ? 'aborted' : finishReason === 'error' || error ? 'failed' : 'completed',
    };
}

export function hasUsableAssistantResponse(message: UIMessage): boolean {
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

export function getChatCompletion(message: UIMessage): ChatCompletion | undefined {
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
}): ChatCompletion {
    const actions = input.actions.map(action => ({ ...action, toolName: canonicalChatToolName(action.toolName) }));
    const recordedNames = new Set(actions.map(action => action.toolName));
    // Include preflight/schema failures that happened before a server action was reserved.
    for (const part of input.message.parts) {
        const value = asRecord(part);
        if (!value || typeof value.type !== 'string' || !(value.type.startsWith('tool-') || value.type === 'dynamic-tool')) continue;
        const name = canonicalChatToolName(String(value.toolName ?? value.type.slice(5)));
        if (name === 'publishProgress' || recordedNames.has(name)) continue;
        if (value.state === 'output-error' || value.state === 'output-denied' || asRecord(value.output)?.ok === false)
            actions.push({
                id: String(value.toolCallId),
                toolName: name,
                state: 'failed',
                failure: chatToolFailure(value.state === 'output-denied' ? 'Access denied' : (value.errorText ?? asRecord(value.output)?.error), name),
            });
        else if (value.state === 'output-available' && asRecord(value.output)?.ok !== false && !asRecord(value.output)?.control)
            actions.push({ id: String(value.toolCallId), toolName: name, state: 'completed' });
    }
    const completed = [...new Set(actions.filter(action => action.state === 'completed').map(action => action.toolName))];
    const reportProduced = input.report?.saved || input.report?.pendingReview;
    const unfinished: string[] = actions
        .filter(
            (action, index) =>
                action.state !== 'completed' &&
                !(
                    reportProduced &&
                    (['createWorkReport', 'updateWorkReport', 'finishAnalysis'].includes(action.toolName) || (input.chartRequired && action.toolName === 'chartBuilder'))
                ) &&
                !actions.slice(index + 1).some(next => next.toolName === action.toolName && next.state === 'completed'),
        )
        .map(action => action.failure?.code ?? 'TOOL_FAILED');
    if (input.report && !reportProduced) unfinished.push('REPORT_NOT_SAVED');
    if (input.chartRequired && !reportProduced && !completed.includes('chartBuilder')) unfinished.push('CHART_NOT_CREATED');
    if (input.failed || input.error) unfinished.push('EXECUTION_INTERRUPTED');
    const hasContent = input.message.parts.some(part => part.type === 'text' && part.text.trim()) || completed.length > 0 || reportProduced;
    const status = input.aborted ? 'aborted' : unfinished.length ? (hasContent ? 'partial' : 'failed') : hasContent ? 'completed' : 'failed';
    return { status, completed, unfinished: [...new Set(unfinished)], report: input.report, canContinue: status !== 'completed' && !unfinished.includes('ACCESS_DENIED') };
}

/** Resume the root user request even after multiple interrupted continuation turns. */
export function getChatResumeRequest<T extends { id: string; role: string; metadata?: unknown }>(messages: T[], responseId: string) {
    const response = messages.find(message => message.id === responseId && message.role === 'assistant');
    if (!response || !getChatCompletion({ ...response, role: 'assistant', parts: [] })?.canContinue) return null;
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
