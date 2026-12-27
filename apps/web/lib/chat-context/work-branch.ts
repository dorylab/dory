import type { UIMessage } from 'ai';
import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { chatContextSchema, referenceKey, type ChatMetadata, type ChatSubmission } from './types';
import { readOnlyPrompt } from './work-queue';
import { mentionLabel, validMentionSpans } from './mentions';

/** Only editable text and typed references cross the boundary. No files, write grants, tool outputs or retry keys. */
export function workBranchDraft(message: UIMessage, sessionId: string): ChatSubmission {
    let text = getChatResponseText(message.parts);
    const saved = chatContextSchema.safeParse(message.metadata);
    const context = saved.success ? saved.data : null;
    const references =
        context?.references
            .filter(ref => ref.kind !== 'artifact')
            .map(ref => (ref.kind === 'report' ? { kind: ref.kind, id: ref.id, title: ref.title, revision: ref.revision, version: ref.version } : ref)) ?? [];
    const keys = new Set(references.map(referenceKey));
    const prior = context?.mentionSpans?.filter(span => keys.has(span.referenceKey)) ?? [];
    const spans = validMentionSpans(text, references, prior) ? prior : [];
    for (const ref of references) {
        const key = referenceKey(ref);
        if (spans.some(span => span.referenceKey === key)) continue;
        text += text ? ' ' : '';
        const start = text.length;
        text += mentionLabel(ref);
        spans.push({ start, end: text.length, referenceKey: key });
    }
    return { text, files: [], references, mentionSpans: spans, branchFrom: { sessionId, messageId: message.id } };
}

/** Locate the saved user request without assuming that every reply immediately follows a new question. */
export function originalQuestion(history: UIMessage[], responseId: string) {
    const index = history.findIndex(item => item.id === responseId && item.role === 'assistant');
    if (index < 1) return null;
    const metadata = history[index].metadata as ChatMetadata | undefined;
    const id = metadata?.resumeUserMessageId ?? metadata?.userMessageId;
    return history.slice(0, index).findLast(item => item.role === 'user' && (!id || item.id === id)) ?? null;
}

export function regenerationDraft(history: UIMessage[], responseId: string): ChatSubmission | null {
    const prior = originalQuestion(history, responseId);
    if (!prior || !readOnlyPrompt(prior) || prior.parts.some(part => part.type !== 'text')) return null;
    const result = chatContextSchema.safeParse(prior.metadata ?? {});
    if (!result.success) return null;
    const response = history.find(item => item.id === responseId)?.metadata as ChatMetadata | undefined;
    if (response?.reportDocumentId || response?.reportSave || response?.completion?.report?.documentId || response?.steering || response?.clarifications?.length) return null;
    const text = getChatResponseText(prior.parts).trim();
    if (!text) return null;
    return {
        text,
        files: [],
        regenerateMessageId: responseId,
        writeChoice: { mode: 'read' },
        outputIntent: 'answer',
        references: result.data.references,
        mentionSpans: result.data.mentionSpans,
    };
}
