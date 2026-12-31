import { DefaultChatTransport, type UIMessage } from 'ai';
import type { WorkWriteState } from '@dory/shared/types/work-write';
import { applyApprovalReceipts, pendingApprovalRequestId } from '@dory/shared/utils/approval-completion';

export function createChatTransport(transportFetch?: typeof fetch) {
    return new DefaultChatTransport({
        fetch: transportFetch,
        prepareSendMessagesRequest({ id, messages, trigger, messageId, body }) {
            const current = messages.at(-1);
            if (current?.role !== 'user') throw new Error('A user message is required.');
            return { body: { ...body, id, trigger, messageId, requestMessageId: current.id, messages: [current] } };
        },
    });
}

// A decision can arrive while the next response is streaming. Derive the display
// from this session's receipts without replacing SDK history or replaying tools.
export function projectApprovalMessages(messages: UIMessage[], state?: Pick<WorkWriteState, 'batches' | 'actions' | 'approvalReceipts'>) {
    if (!state) return messages;
    // Current servers also include statuses for pending siblings outside the visible picker.
    const receipts = state.approvalReceipts ?? [
        ...state.batches.map(batch => ({
            requestId: batch.requestId,
            status: batch.status,
            partialWrite: batch.steps.some(step => step.status === 'success' || (step.affected ?? 0) > 0),
        })),
        ...(state.actions ?? []),
    ];
    if (!receipts.length) return messages;
    const byRequest = new Map<string, NonNullable<WorkWriteState['approvalReceipts']>>();
    for (const receipt of receipts) {
        const group = byRequest.get(receipt.requestId);
        if (group) group.push(receipt);
        else byRequest.set(receipt.requestId, [receipt]);
    }
    return messages.map(message => {
        const requestId = message.role === 'assistant' && pendingApprovalRequestId(message.metadata);
        if (!requestId) return message;
        const metadata = applyApprovalReceipts(message.metadata, byRequest.get(requestId) ?? []);
        return metadata === message.metadata ? message : { ...message, metadata };
    });
}

// Only replace a matching version, never drop an optimistic message on a late GET.
export function syncHistory(current: UIMessage[], saved: UIMessage[]) {
    if (!saved.length || current.length > saved.length) return current;
    type Version = { requestId?: string; revision?: number; reportRevision?: number; completion?: unknown };
    for (const [i, message] of current.entries()) {
        const incoming = saved[i];
        if (!incoming || message.id !== incoming.id || message.role !== incoming.role) return current;
        const local = message.metadata as Version | undefined;
        const remote = incoming.metadata as Version | undefined;
        if (local?.requestId && local.requestId !== remote?.requestId) return current;
        if (local?.completion && !remote?.completion) return current;
        if ((local?.revision ?? 0) > (remote?.revision ?? 0) || (local?.reportRevision ?? 0) > (remote?.reportRevision ?? 0)) return current;
    }
    return saved;
}

type Finish = { message: UIMessage; messages: UIMessage[]; isAbort: boolean; isDisconnect: boolean; isError: boolean };
type Update = (update: (messages: UIMessage[]) => UIMessage[]) => void;

export async function reconcileFinish(event: Finish, update: Update, load: () => Promise<{ messages: UIMessage[] }>) {
    if (!event.isAbort && !event.isDisconnect && !event.isError) return;
    const last = event.messages.at(-1);
    const user = event.messages.findLast(message => message.role === 'user');
    if (!user || !last || (event.isError && !event.isDisconnect && last.role !== 'assistant')) return;
    const requestId = (event.message.metadata as { requestId?: string } | undefined)?.requestId;
    if (last.role === 'assistant' && last.id === event.message.id) {
        update(previous =>
            previous.map(item => {
                if (item.id !== last.id || (item.metadata as { completion?: unknown } | undefined)?.completion) return item;
                const status = event.isAbort ? 'aborted' : 'partial';
                return {
                    ...item,
                    parts: item.parts.map(part => (part.type === 'text' || part.type === 'reasoning' ? { ...part, state: 'done' as const } : part)),
                    metadata: {
                        ...(item.metadata as object),
                        responseStatus: status,
                        completion: {
                            status,
                            canContinue: false,
                            completed: [],
                            unfinished: event.isAbort ? [] : ['EXECUTION_INTERRUPTED'],
                        },
                    },
                };
            }),
        );
    }
    // Cancelling the client reader may race the server's onEnd transaction.
    for (const delay of [100, 400, 1200, 3000]) {
        await new Promise(resolve => setTimeout(resolve, delay));
        const saved = await load().catch(() => undefined);
        const response = saved?.messages.find(item => {
            const metadata = item.metadata as { userMessageId?: string; requestId?: string; completion?: unknown } | undefined;
            return item.role === 'assistant' && metadata?.userMessageId === user.id && metadata.completion && (!requestId || requestId === metadata.requestId);
        });
        if (!response) continue;
        update(previous => (previous.at(-1)?.id !== last.id ? previous : [...previous.slice(0, last.role === 'assistant' ? -1 : previous.length), response]));
        return;
    }
}
