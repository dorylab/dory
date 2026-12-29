import type { MemoryUpdate } from '@dory/shared/types/knowledge-memory';

// The browser preview and server validation must use the exact same base offsets.
// Never search inside an earlier replacement or match a passage more than once.
export function applyMemoryUpdates(contentText: string, updates: MemoryUpdate[]): string {
    const replacements: { start: number; end: number; text: string }[] = [];
    const additions: string[] = [];
    for (const update of updates) {
        const text = update.newText.trim();
        if (!text) throw new Error('MEMORY_PATCH_CONFLICT');
        if (!update.oldText) {
            if (!additions.includes(text) && !contentText.includes(text)) additions.push(text);
            continue;
        }
        const start = contentText.indexOf(update.oldText);
        if (!update.oldText.trim() || start < 0 || start !== contentText.lastIndexOf(update.oldText) || contentText.trim() === update.oldText.trim()) {
            throw new Error('MEMORY_PATCH_CONFLICT');
        }
        replacements.push({ start, end: start + update.oldText.length, text });
    }

    let result = contentText;
    let boundary = contentText.length;
    for (const { start, end, text } of replacements.sort((a, b) => b.start - a.start)) {
        if (end > boundary) throw new Error('MEMORY_PATCH_CONFLICT');
        result = result.slice(0, start) + text + result.slice(end);
        boundary = start;
    }
    if (additions.length) result = [result.trimEnd(), ...additions].filter(Boolean).join('\n\n');
    return result;
}
