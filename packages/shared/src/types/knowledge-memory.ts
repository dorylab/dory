import type { KnowledgeTarget } from './knowledge-object';

export type MemoryScope = { organizationId: string; userId: string; connectionId: string; knowledgeModelId?: string | null };
export type MemoryDocument = { id: string; connectionId: string; knowledgeModelId: string | null; revision: number; contentText: string };
export type MemoryVersion = { revision: number; createdAt: Date | string; createdBy: string; origin: string };
export type MemorySample = { sql: string; occurrences: number; database: string | null };
export type MemoryPreview = { token: string; model: string; queries: MemorySample[]; total: number; inputTokens: number; outputTokens: number; memory: string };
export type MemoryUpdate = { oldText: string; newText: string; reason: string };
export type MemoryLearningResult = { revision: number | null; contentText: string; updates: MemoryUpdate[] };
export type MemorySuggestion = {
    candidateId?: string;
    sourceKey?: string;
    key: string;
    text: string;
    connectionId: string;
    revision: number | null;
    target?: KnowledgeTarget;
    knowledgeModelId?: string | null;
    origin?: 'sql' | 'chat';
};

export function appendMemoryText(previous: string, selection: string) {
    const addition = selection.trim();
    if (!addition || previous.includes(addition)) return null;
    return [previous.trimEnd(), addition].filter(Boolean).join('\n\n');
}

// Both preview and publication use the exact same, unambiguous edit.
export function publishMemoryText(previous: string, selection: string, replaceText?: string) {
    if (replaceText === undefined) return appendMemoryText(previous, selection);
    const start = previous.indexOf(replaceText);
    const next = selection.trim();
    if (!next || !replaceText.trim() || next === replaceText || start < 0 || start !== previous.lastIndexOf(replaceText)) return null;
    return previous.slice(0, start) + next + previous.slice(start + replaceText.length);
}
