import type { UIMessage } from 'ai';
import { isToolUIPart } from 'ai';
import type { WorkWriteState } from '@dory/shared/types/work-write';
import { z } from 'zod';
import type { ChatMetadata } from './types';
import { isReportEditRequest, requestedReportLayout } from './output-intent';

export const queuedDrafts = z.array(z.object({ id: z.string().uuid(), text: z.string().trim().min(1) }));
export type QueuedDraft = z.infer<typeof queuedDrafts>[number];

export function readQueuedDrafts(storage: Pick<Storage, 'getItem'>, key: string): QueuedDraft[] {
    try {
        return queuedDrafts.parse(JSON.parse(storage.getItem(key) ?? '[]'));
    } catch {
        return [];
    }
}

export function saveQueuedDrafts(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string, items: QueuedDraft[]) {
    try {
        if (items.length) storage.setItem(key, JSON.stringify(items));
        else storage.removeItem(key);
        return true;
    } catch {
        return false;
    }
}

export function pendingActions(state?: WorkWriteState) {
    return !state || [...state.batches, ...(state.actions ?? [])].some(item => ['pending', 'running', 'unknown'].includes(item.status));
}

/** Dory report writes are independent of the data source's read-only mode. */
export function readOnlyPrompt(message: UIMessage | undefined) {
    if (message?.role !== 'user') return false;
    const meta = message.metadata as ChatMetadata | undefined;
    if (
        meta?.outputIntent === 'report' ||
        meta?.sourceMessageId ||
        meta?.sqlHandoffId ||
        meta?.references?.some(reference => reference.kind === 'report' && reference.visualMode === 'edit')
    )
        return false;
    const text = message.parts.flatMap(part => (part.type === 'text' ? [part.text] : [])).join(' ');
    return !!text.trim() && !requestedReportLayout(text) && !isReportEditRequest(text);
}

// Keep this list aligned with the read-only tools in chat-analysis. Unknown tools must leave the message queued.
const readTools = new Set([
    'publishProgress',
    'dory_read',
    'dory_run_readonly_sql',
    'readAttachment',
    'queryAttachment',
    'searchAttachment',
    'search_assets',
    'read_asset',
    'exploreSchema',
    'getSchemaGraph',
    'pluginSource',
    'listConnections',
    'lanceDB',
    'readArtifact',
    'sqlRunner',
    'chartBuilder',
    'readWorkReport',
]);
export function isWorkReadTool(name: string) {
    return readTools.has(name);
}

/** A text stream or a completed read tool is interruptible. Never preempt writes or approvals. */
export function canRedirectTurn(message: UIMessage | undefined, readOnly: boolean, waiting: boolean) {
    if (!readOnly || waiting || message?.role !== 'assistant') return false;
    let safe = false;
    for (const part of message.parts) {
        if (part.type === 'text' && part.text.trim()) safe = true;
        if (!isToolUIPart(part)) continue;
        const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5);
        if (part.state !== 'output-available' || !isWorkReadTool(name)) return false;
        safe = true;
    }
    return safe;
}

/** Three-way reconciliation for a tab with unsaved edits. Remote cancellations and edits take precedence. */
export function mergeQueue(previous: QueuedDraft[], local: QueuedDraft[], remote: QueuedDraft[]) {
    const original = new Map(previous.map(item => [item.id, item.text]));
    const localById = new Map(local.map(item => [item.id, item]));
    const remoteIds = new Set(remote.map(item => item.id));
    const drafts: QueuedDraft[] = [];
    for (const item of remote) {
        if (original.get(item.id) === item.text) {
            const current = localById.get(item.id);
            if (current) drafts.push(current);
        } else drafts.push(item);
    }
    return [...drafts, ...local.filter(item => !original.has(item.id) && !remoteIds.has(item.id))];
}

export function sameQueue(a: QueuedDraft[], b: QueuedDraft[]) {
    return a.length === b.length && a.every(({ id, text }, index) => b[index].id === id && b[index].text === text);
}

// A browser may reopen with an old sessionStorage snapshot after another tab cancelled or sent an item.
// Keep only acknowledged IDs here. Drafts that never reached the server and legacy browser queues are recoverable.
export function restoreQueue(local: QueuedDraft[], remote: QueuedDraft[], acknowledged: unknown) {
    const ids = new Set(Array.isArray(acknowledged) ? acknowledged : []);
    return mergeQueue(
        [],
        local.filter(item => !ids.has(item.id)),
        remote,
    );
}
