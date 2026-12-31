import { safeValidateUIMessages, type UIMessage, type ToolSet } from 'ai';
import { z } from 'zod';
import { usedKnowledgeRefs } from '@/lib/agent-runs/applied-knowledge';
import { record } from '@/lib/agent-runs/sql-result';

// Historical tool inputs are also checked against this schema by createAgentUIStream.
// Enforce a new decision only on execution, never on a replayed result.
export function requireKnowledgeDecision(sql: ToolSet[string]): ToolSet[string] {
    if (!(sql.inputSchema instanceof z.ZodObject)) return sql;
    return {
        ...sql,
        inputSchema: sql.inputSchema.safeExtend({
            knowledgeNotUsedReason: z.string().trim().max(400).optional().describe('When usedKnowledgeRefs is empty, explain why the available definitions do not apply.'),
            usedKnowledgeRefs: usedKnowledgeRefs.describe('Required for this turn. Provide each applied ref, sourceVersion, reason and result set index. Use [] for none.'),
        }),
    };
}

// Keep artifact provenance, row counts, column definitions and result-set indices intact.
// Only the model-facing copy is reduced. UI parts and persisted evidence stay untouched.
export function modelPreview(output: unknown): unknown {
    const result = { ...record(output) };
    if (!output || typeof output !== 'object' || Array.isArray(output)) return output;
    for (const key of ['rows', 'previewRows', 'result']) {
        const rows = result[key];
        if (!Array.isArray(rows) || !Array.isArray(result.columns)) continue;
        let size = 0;
        const preview = [];
        for (const row of rows) {
            size += JSON.stringify(row)?.length ?? 0;
            if (preview.length === 32 || size > 12000) break;
            preview.push(row);
        }
        if (preview.length < rows.length) {
            result[key] = preview;
            result.previewTruncated = true;
            result.rowCount ??= rows.length;
        }
    }
    for (const key of ['resultSets', 'sets']) if (Array.isArray(result[key])) result[key] = result[key].map(modelPreview);
    return result;
}

export function applyQueryPreviews(tools: ToolSet) {
    for (const name of ['sqlRunner', 'queryAttachment', 'pluginSource', 'lanceDB', 'readArtifact']) {
        const tool = tools[name];
        if (!tool || tool.toModelOutput) continue;
        tools[name] = { ...tool, toModelOutput: ({ output }: { output: unknown }) => ({ type: 'json' as const, value: modelPreview(output) as import('ai').JSONValue }) };
    }
}

// The SDK handles missing terminal tools by converting them to dynamic parts.
// Quarantine corrupt historical records only; the current turn is always validated by the SDK.
export async function compatibleAgentHistory(messages: UIMessage[], tools: ToolSet, currentId: string) {
    const history: UIMessage[] = [];
    let omitted = false;
    for (const message of messages) {
        if (message.id === currentId) {
            history.push(message);
            continue;
        }
        const checked = await safeValidateUIMessages({ messages: [message], tools });
        if (checked.success) history.push(...checked.data);
        else {
            omitted = true;
            const text = message.parts.filter(part => part.type === 'text' && typeof part.text === 'string');
            if (text.length) history.push({ ...message, parts: text });
        }
    }
    return { history, omitted };
}
