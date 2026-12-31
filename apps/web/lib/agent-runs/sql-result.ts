import { readPluginResultSource } from '@dory/shared/utils/chat-chart';
import type { SqlResultPart } from '@/components/@dory/ui/ai/sql-result/type';

export function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Unwrap both SDK model messages and persisted UI tool parts. */
export function toolResultValue(value: unknown): Record<string, unknown> {
    const part = record(value);
    const output = part.output ?? part.result ?? (part.type === 'data' ? part.data : part.value);
    const wrapped = record(output);
    return record(wrapped.type === 'json' ? wrapped.value : output);
}

// Only tabular plugin results carry an Artifact. Metadata calls and legacy
// plugin JSON must not displace the last chartable result.
function pluginQuery(part: Record<string, unknown>) {
    const name = String(part.toolName ?? String(part.type ?? '').replace(/^tool-/, ''));
    if (!['pluginSource', 'dory_plugin_source', 'lanceDB', 'dory_lancedb'].includes(name)) return undefined;
    const output = toolResultValue(part);
    if (typeof output.artifactId === 'string' && Array.isArray(output.rows) && Array.isArray(output.columns)) return readPluginResultSource(output.pluginSource);
    return undefined;
}

// A pending or failed read must not silently fall back to an earlier result.
export function isQueryToolPart(value: unknown): boolean {
    const part = record(value);
    const name = String(part.toolName ?? String(part.type ?? '').replace(/^tool-/, ''));
    const input = record(part.input ?? part.args);
    if (
        ['pluginSource', 'dory_plugin_source'].includes(name) &&
        input.operation === 'read' &&
        !['listDatabases', 'listTables', 'describeTable', 'describeMetadata'].includes(String(input.method))
    )
        return true;
    if (['lanceDB', 'dory_lancedb'].includes(name) && ['query', 'search', 'compare_search'].includes(String(input.operation))) return true;
    return Boolean(pluginQuery(part)) || isSqlToolPart(part);
}

export function isSqlToolPart(value: unknown): boolean {
    const part = record(value);
    return (
        ['sqlRunner', 'dory_run_readonly_sql', 'queryAttachment', 'dory_query_attachment'].includes(String(part.toolName ?? String(part.type ?? '').replace(/^tool-/, ''))) ||
        toolResultValue(part).type === 'sql-result'
    );
}

// Resolve a preview by its actual result-set index. Older batches without an
// explicit mapping cannot safely be associated with an arbitrary artifact.
export function previewArtifact(output: Record<string, unknown>) {
    if (typeof output.artifactId === 'string') return output.artifactId;
    const artifacts = Array.isArray(output.artifactIds) ? output.artifactIds : Array.isArray(output.artifacts) ? output.artifacts.map(item => record(item).artifactId) : [];
    const sets = Array.isArray(output.resultSetIds) ? output.resultSetIds : [];
    const previewIndex = output.previewSetIndex ?? output.setIndex;
    const index =
        sets.length && typeof previewIndex === 'number'
            ? sets.findIndex(item => record(item).setIndex === previewIndex && (!output.sessionId || record(item).sessionId === output.sessionId))
            : artifacts.length === 1 && sets.length <= 1
              ? 0
              : -1;
    if ((sets.length && sets.length !== artifacts.length) || typeof artifacts[index] !== 'string') return undefined;
    return artifacts[index] as string;
}

/** Read both the chat SQL envelope and the persisted multi-connection tool output. */
export function getSqlResultFromPart(value: unknown, fallbackMessage = ''): SqlResultPart | null {
    const part = record(value);
    const candidate = toolResultValue(part);
    const name = part.toolName ?? (typeof part.type === 'string' ? part.type.replace(/^tool-/, '') : '');
    const savedQuery =
        ['sqlRunner', 'dory_run_readonly_sql', 'queryAttachment', 'dory_query_attachment'].includes(String(name)) &&
        Array.isArray(candidate.result) &&
        Array.isArray(candidate.columns);
    const attachmentQuery = ['queryAttachment', 'dory_query_attachment'].includes(String(name)) && Array.isArray(candidate.rows) && Array.isArray(candidate.columns);
    const plugin = pluginQuery(part);
    const failed = isSqlToolPart(part) && (candidate.ok === false || Boolean(candidate.error) || part.state === 'output-error' || Boolean(part.errorText));
    if (candidate.type !== 'sql-result' && !savedQuery && !attachmentQuery && !plugin && !failed) return null;
    const input = record(part.input ?? part.args);
    const error = record(candidate.error);
    const manual = record(candidate.manualExecution);
    const artifactId = previewArtifact(candidate);
    const preview = candidate.previewRows ?? candidate.result ?? candidate.rows;
    return {
        type: 'sql-result',
        ok: failed ? false : savedQuery || attachmentQuery || plugin ? candidate.ok !== false : candidate.ok === true,
        ...(artifactId ? { artifactId } : {}),
        sql: plugin ? '' : String(candidate.sql ?? input.sql ?? ''),
        ...(plugin
            ? {
                  plugin: {
                      artifactId: String(candidate.artifactId),
                      connectionId: String(candidate.connectionId ?? input.connectionId ?? ''),
                      source: plugin,
                  },
              }
            : {}),
        database: typeof candidate.database === 'string' ? candidate.database : typeof input.database === 'string' ? input.database : null,
        manualExecution: candidate.ok === false && manual.required ? { required: true, reason: 'non-readonly-query' } : undefined,
        previewRows: (Array.isArray(candidate.previewRows)
            ? candidate.previewRows
            : savedQuery
              ? (candidate.result as unknown[])
              : attachmentQuery || plugin
                ? (candidate.rows as unknown[])
                : []
        ).filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row)),
        columns: Array.isArray(candidate.columns)
            ? candidate.columns.map(value => {
                  const column = record(value);
                  return { name: String(column.name ?? ''), type: column.type == null ? null : String(column.type) };
              })
            : [],
        rowCount: typeof candidate.rowCount === 'number' ? candidate.rowCount : undefined,
        truncated: Boolean(
            candidate.truncated ||
            candidate.previewTruncated ||
            candidate.limited ||
            candidate.hasMore ||
            plugin?.scope === 'partial' ||
            (typeof candidate.rowCount === 'number' && Array.isArray(preview) && candidate.rowCount > preview.length),
        ),
        durationMs: typeof candidate.durationMs === 'number' ? candidate.durationMs : typeof candidate.executionTimeMs === 'number' ? candidate.executionTimeMs : undefined,
        error: candidate.ok === false && candidate.error ? { message: String(error.message ?? fallbackMessage) } : undefined,
        timestamp: typeof candidate.timestamp === 'string' ? candidate.timestamp : undefined,
    };
}
