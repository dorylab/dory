import { isChatWriteTool, type ChatCheckpoints } from '@dory/shared/types/chat-checkpoints';
import type { ChatTimelineItem } from '@/lib/agent-runs/chat-timeline';
import type { AgentRunEventLike } from '@/lib/agent-runs/summary';
import type { ChatMessageToolRow } from './chat-tool-activity';

function receiptId(output: unknown) {
    if (!output || typeof output !== 'object') return;
    const result = output as { actionId?: string; data?: { id?: unknown }; id?: unknown };
    return result.actionId === 'query.change' && result.data ? result.data.id : result.id;
}

/** Only suppress a write if its own receipt is already displayed in the conversation. */
export function visibleTraceActivity(
    items: ChatTimelineItem[],
    rows: ChatMessageToolRow[],
    events: AgentRunEventLike[],
    approvalIds: string[],
    checkpoints?: ChatCheckpoints | null,
) {
    if (!approvalIds.length) return { items, rows, events };
    const receipts = new Set(approvalIds.filter(Boolean));
    const hasReceipt = (id: unknown) => typeof id === 'string' && receipts.has(id);
    const calls = new Set<string>();
    const eventIds = new Set<string>();
    for (const action of checkpoints?.actions ?? []) {
        if (!isChatWriteTool(action.toolName) || !hasReceipt(action.receiptId)) continue;
        eventIds.add(action.id);
        if (action.toolCallId) calls.add(action.toolCallId);
    }
    for (const row of rows) {
        if (isChatWriteTool(row.toolName) && hasReceipt(receiptId(row.output))) calls.add(row.toolCallId);
    }
    // A running event may arrive before its terminal event supplies the receipt.
    // Collect all linked calls before filtering so event order cannot leave a stale step.
    const covered = new Set<AgentRunEventLike>();
    for (const event of events) {
        if (!isChatWriteTool(event.toolName ?? '')) continue;
        if (!hasReceipt(event.inputSummary?.batchId) && !hasReceipt(receiptId(event.outputSummary)) && !(event.eventId && eventIds.has(event.eventId))) continue;
        covered.add(event);
        if (event.eventId) eventIds.add(event.eventId);
        const call = event.inputSummary?.toolCallId;
        if (typeof call === 'string') calls.add(call);
    }
    for (const entry of checkpoints?.entries ?? []) {
        if (entry.kind === 'tool' && entry.eventId && eventIds.has(entry.eventId)) calls.add(entry.id);
    }
    return {
        rows: rows.filter(row => !isChatWriteTool(row.toolName) || !calls.has(row.toolCallId)),
        items: items.filter(item => (item.kind === 'tool' ? !calls.has(item.toolCallId) : !item.relatedToolCallId || !calls.has(item.relatedToolCallId))),
        events: events.filter(event => {
            if (!isChatWriteTool(event.toolName ?? '')) return true;
            const id = event.inputSummary?.toolCallId;
            return !covered.has(event) && !(event.eventId && eventIds.has(event.eventId)) && !(typeof id === 'string' && calls.has(id));
        }),
    };
}
