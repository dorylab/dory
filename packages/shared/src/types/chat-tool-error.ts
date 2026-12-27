const failureCodes = [
    'ACCESS_DENIED',
    'SOURCE_UNAVAILABLE',
    'EVIDENCE_REQUIRED',
    'REPORT_CONFLICT',
    'DATABASE_REQUIRED',
    'INVALID_FIELDS',
    'EMPTY_RESULT',
    'TRANSIENT',
    'TOOL_FAILED',
] as const;

export const SQL_DATABASE_RECOVERY =
    'Retry the read-only query on the same connection. Pass the selected database in the database argument or qualify table names with that database. If the tool requires an explicit database, supply the database argument even for qualified SQL. Use the verified selection or database inspection result. Never guess or issue USE.';

export type ChatToolFailure = {
    code: (typeof failureCodes)[number];
    message: string;
    retryable: boolean;
    recovery: string;
    affectedTool: string;
};

/** Tool errors cross SDK/history boundaries as either objects or JSON strings. */
export function readChatToolFailure(error: unknown): ChatToolFailure | null {
    let value = error instanceof Error ? error.message : error;
    for (let depth = 0; depth < 3; depth++) {
        if (typeof value === 'string') {
            try {
                value = JSON.parse(value);
            } catch {
                return null;
            }
        }
        if (!value || typeof value !== 'object') return null;
        const entry = value as Record<string, unknown>;
        if (
            failureCodes.some(code => code === entry.code) &&
            typeof entry.message === 'string' &&
            typeof entry.retryable === 'boolean' &&
            typeof entry.recovery === 'string' &&
            typeof entry.affectedTool === 'string'
        )
            return entry as ChatToolFailure;
        value = entry.message ?? entry.error;
    }
    return null;
}

/** Public diagnostics must not distinguish missing private resources from denied ones. */
export function chatToolFailure(error: unknown, toolName: string): ChatToolFailure {
    const parsed = readChatToolFailure(error);
    if (parsed) return { ...parsed, affectedTool: toolName };
    const value = error && typeof error === 'object' ? (error as { message?: string; code?: unknown; status?: number; retryable?: boolean }) : {};
    const raw = typeof value.message === 'string' ? value.message : String(error);
    const anchorConflict = /(?:edit|empty) anchor|anchor (?:not found|matches)/i.test(raw);
    const databaseQuery = toolName === 'sqlRunner' || toolName === 'dory_run_readonly_sql';
    const databaseRequired = databaseQuery && (value.code === 'ER_NO_DB_ERROR' || /\b(?:ER_NO_DB_ERROR|No database selected|Choose an explicit database)\b/i.test(raw));
    const query = databaseQuery || toolName === 'exploreSchema' || toolName === 'dory_explore_schema' || toolName === 'queryAttachment' || toolName === 'dory_query_attachment';
    const queryInput =
        query &&
        (['42601', '42703', '42702', '42P01', 'ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE', 'ER_PARSE_ERROR'].includes(String(value.code)) ||
            /no such (?:table|column|function)|unknown (?:column|table|identifier)|(?:column|relation|table|function|identifier).*(?:does not exist|doesn't exist|not found)/i.test(
                raw,
            ) ||
            /syntax error|parser error|binder error|no column named|ambiguous (?:column|reference)|invalid (?:object|column) name/i.test(raw));
    const invalidInput =
        ['ACTION_INPUT_INVALID', 'INVALID_INPUT', 'CONNECTION_REQUIRED', 'INVALID_ARGUMENT', 'INVALID_PARAMS'].includes(String(value.code)) ||
        /TOOL_INPUT_INVALID|InvalidToolInput|JSONParseError|invalid (?:input|arguments?|parameters?)/i.test(raw) ||
        /choose an explicit (?:connectionId|database)|is required for this operation|missing required (?:field|parameter|argument)/i.test(raw);
    const denied =
        value.code === 401 ||
        value.code === 403 ||
        value.status === 401 ||
        value.status === 403 ||
        /FORBIDDEN|ACCESS_DENIED|SCOPE_MISMATCH|SCOPE_MISSING|UNAUTHORIZED|^42501$/.test(String(value.code)) ||
        /access denied|permission denied|not permitted|outside.*scope|another conversation|unavailable\.$|not authorized|insufficient privileges/i.test(raw) ||
        (!anchorConflict && !queryInput && /not found/i.test(raw));
    const code: ChatToolFailure['code'] = denied
        ? 'ACCESS_DENIED'
        : databaseRequired
          ? 'DATABASE_REQUIRED'
          : invalidInput || queryInput || /WORK_REFERENCE_INVALID|Chart columns do not match its evidence|Repeated X values/i.test(raw)
            ? 'INVALID_FIELDS'
            : /changed|version|revision|anchor/i.test(raw)
              ? 'REPORT_CONFLICT'
              : /expired|no longer available|checksum|upload.*again|attachment unavailable/i.test(raw)
                ? 'SOURCE_UNAVAILABLE'
                : /no unique|no successful|no.*query result|evidence.*required/i.test(raw)
                  ? 'EVIDENCE_REQUIRED'
                  : /column|field|pie requires|numeric|positive total/i.test(raw)
                    ? 'INVALID_FIELDS'
                    : /no rows|no data to chart/i.test(raw)
                      ? 'EMPTY_RESULT'
                      : /timeout|timed out|temporar|ECONNRESET|429|503/i.test(raw)
                        ? 'TRANSIENT'
                        : 'TOOL_FAILED';
    const recovery = {
        ACCESS_DENIED: 'Ask the user to select an accessible source. Do not bypass permissions or search unrelated sources.',
        SOURCE_UNAVAILABLE:
            'If the original attachment is still accessible, inspect it and rerun the relevant queryAttachment query. Otherwise ask the user to restore the source.',
        EVIDENCE_REQUIRED: 'Select the relevant returned artifactId. Use queryAttachment for attachment data, sqlRunner only for database data. Ask if several sources match.',
        REPORT_CONFLICT: 'Read the latest report and its saved receipt before retrying. Reconcile the requested change; preserve human edits.',
        DATABASE_REQUIRED: SQL_DATABASE_RECOVERY,
        INVALID_FIELDS: /Repeated X values/i.test(raw)
            ? 'Rerun the selected source query with one row per X value and a separate column per metric. Inspect the reported varying dimensions; filter to comparable periods and pivot long-form metrics in SQL. Then call chartBuilder with the NEW artifactId. Do not repeat the failed chart on the same result or silently sum/discard rows.'
            : /WORK_REFERENCE_INVALID/.test(raw)
              ? 'Read the existing draft if a document ID was returned. Use the available evidence columns in the diagnostic to correct visual keys, or rerun the query if the required data is missing. Save the corrected report with verified artifact references.'
              : toolName === 'dory_read' || toolName === 'dory_write'
                ? 'Use describe for this action, then correct the indicated input fields. Keep the requested action, scope and values unchanged.'
                : query
                  ? 'Inspect the selected source schema and correct the read-only query using verified table and column names.'
                  : 'Check the tool schema and available evidence. Correct the indicated arguments without inventing data or changing the user request.',
        EMPTY_RESULT: 'Explain that the selected query returned no data. Do not claim a chart was created.',
        TRANSIENT: 'Check current source or report state before retrying. Do not repeat a write whose outcome is unknown.',
        TOOL_FAILED: 'Inspect the failure. Stop this step if it cannot be repaired; preserve successful results.',
    }[code];
    return {
        code,
        message: denied ? 'The requested resource is unavailable or access is denied.' : raw,
        retryable: value.retryable !== false && !['ACCESS_DENIED', 'EMPTY_RESULT', 'TOOL_FAILED'].includes(code),
        recovery,
        affectedTool: toolName,
    };
}
