import type { JSONObject, JSONValue, LanguageModelV4Prompt, LanguageModelV4ToolResultPart } from '@ai-sdk/provider';

const resultBytes = 16 * 1024;
const promptBytes = 96 * 1024;
const dataTools = new Set(['exploreSchema', 'sqlRunner', 'queryAttachment', 'dory_explore_schema', 'dory_run_readonly_sql', 'dory_query_attachment']);
const omitted = { truncated: true, previewNotice: 'Data omitted from model context. Request fewer columns or a bounded aggregate if needed.' };

function bytes(value: JSONValue) {
    return Buffer.byteLength(JSON.stringify(value));
}

function isObject(value: JSONValue): value is JSONObject {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sampleCell(value: JSONValue): JSONValue {
    if (typeof value === 'string' && value.length > 256) return value.slice(0, 256) + '…';
    if (value && typeof value === 'object' && bytes(value) > 512) return '[omitted]';
    return value;
}

function sampleRow(row: JSONValue): JSONValue {
    if (!isObject(row)) return sampleCell(row);
    return Object.fromEntries(
        Object.entries(row)
            .slice(0, 32)
            .map(([key, value]) => [key, value === undefined ? undefined : sampleCell(value)]),
    );
}

function sample(value: JSONObject, budget: number): JSONObject {
    const preview: JSONObject = {
        ...value,
        truncated: true,
        previewNotice: 'Partial sample for the model. Rows, columns or long values may be omitted. Use an aggregate query for exact totals.',
    };
    // Table previews have one array per result set. SQL and attachment tools return flat rows.
    for (const count of [5, 1, 0]) {
        if (Array.isArray(value.results)) {
            preview.results = Array.isArray(value.results[0])
                ? value.results.slice(0, 5).map(rows => (Array.isArray(rows) ? rows.slice(0, count).map(sampleRow) : []))
                : value.results.slice(0, count).map(sampleRow);
        }
        for (const field of ['result', 'previewRows', 'rows']) {
            const rows = value[field];
            if (Array.isArray(rows)) preview[field] = rows.slice(0, count).map(sampleRow);
        }
        if (bytes(preview) <= budget) return preview;
    }
    return omitted;
}

// Project only the model prompt. Work history, saved artifacts and the UI keep their full results.
// Apply before Desktop transport and again before cloud reservation for existing clients.
export function guestToolPreview(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
    const results: LanguageModelV4ToolResultPart[] = [];
    for (const message of prompt) {
        if (message?.role !== 'tool' || !Array.isArray(message.content)) continue;
        for (const part of message.content) {
            if (part?.type === 'tool-result' && dataTools.has(part.toolName) && part.output?.type === 'json' && isObject(part.output.value)) results.push(part);
        }
    }
    const noticeBytes = bytes(omitted);
    let remaining = promptBytes - results.length * noticeBytes;
    // Prioritize the most recent evidence, keeping each tool call paired with its result.
    const replacements = new Map<LanguageModelV4ToolResultPart, LanguageModelV4ToolResultPart>();
    for (const part of results.reverse()) {
        const output = part.output;
        if (output.type !== 'json' || !isObject(output.value)) continue;
        const budget = Math.min(resultBytes, remaining + noticeBytes);
        const value = bytes(output.value) <= budget ? output.value : budget <= noticeBytes ? omitted : sample(output.value, budget);
        remaining += noticeBytes - bytes(value);
        if (value !== output.value) replacements.set(part, { ...part, output: { ...output, value } });
    }
    if (!replacements.size) return prompt;
    return prompt.map(message => {
        if (message?.role !== 'tool' || !Array.isArray(message.content)) return message;
        return { ...message, content: message.content.map(part => (part?.type === 'tool-result' ? (replacements.get(part) ?? part) : part)) };
    });
}
