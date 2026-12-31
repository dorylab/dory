// An upstream label, tool name, error code or usage payload can contain arbitrary text.
// Keep this projection in sync with the database guard for old clients in 0086.
const diagnosticTools = new Set([
    'sqlRunner',
    'exploreSchema',
    'getSchemaGraph',
    'listConnections',
    'chartBuilder',
    'readArtifact',
    'queryAttachment',
    'readAttachment',
    'searchAttachment',
    'search_assets',
    'read_asset',
    'pluginSource',
    'lanceDB',
    'createWorkReport',
    'readWorkReport',
    'updateWorkReport',
    'finishAnalysis',
    'publishProgress',
    'workWrite',
    'workImport',
    'pluginWrite',
    'dory_read',
    'dory_write',
    'readBack',
    'webSearch',
    'dory_run_readonly_sql',
    'dory_explore_schema',
    'dory_get_schema_graph',
    'dory_list_connections',
    'dory_work_write',
    'dory_plugin_write',
    'dory_finish_work',
]);

const reasons = new Set(['stop', 'length', 'content-filter', 'tool-calls', 'error', 'interrupted', 'other', 'unknown', 'abort']);
const codes = new Set([
    'AI_QUOTA_EXCEEDED',
    'AI_SETUP_REQUIRED',
    'ACCESS_DENIED',
    'SOURCE_UNAVAILABLE',
    'EVIDENCE_REQUIRED',
    'REPORT_CONFLICT',
    'DATABASE_REQUIRED',
    'INVALID_FIELDS',
    'EMPTY_RESULT',
    'TRANSIENT',
    'TOOL_FAILED',
    'TOOL_INPUT_INVALID',
    'INVALID_OUTPUT',
    'RATE_LIMITED',
    'RATE_LIMIT',
    'TIMEOUT',
    'ABORTED',
    'UPSTREAM_ERROR',
    'INVALID_REQUEST',
    'MODEL_ERROR',
    'NETWORK_ERROR',
    'insufficient_quota',
    'rate_limit_exceeded',
    'invalid_api_key',
    'model_not_found',
]);

export type AiDiagnostics = {
    steps?: number;
    retryCount?: number;
    modelRetryCount?: number;
    toolNames?: readonly string[];
    finishReason?: string;
};

// Model IDs may include a catalog or a deployment prefix. Do not accept
// free-form labels, pasted messages, query strings or full endpoint URLs.
export function diagnosticLabel(value: unknown): string | undefined {
    return typeof value === 'string' && /^[a-zA-Z0-9_@.:/+~-]{1,256}$/.test(value) && !value.includes('://') ? value : undefined;
}

export function diagnosticErrorCode(value: unknown) {
    if (value == null) return null;
    if (typeof value === 'string' && codes.has(value)) return value;
    if ((typeof value === 'string' || typeof value === 'number') && /^[45]\d\d$/.test(String(value))) return String(value);
    return 'MODEL_ERROR';
}

export function diagnosticCount(n: unknown) {
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function data(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function counts(value: unknown, keys: string[]) {
    const input = data(value);
    const result: Record<string, number> = {};
    for (const key of keys) {
        const count = diagnosticCount(input[key]);
        if (count != null) result[key] = count;
    }
    return result;
}

export function safeAiDiagnostics(value: unknown): AiDiagnostics {
    const input = data(value);
    const diagnostics: AiDiagnostics = counts(input, ['steps', 'retryCount', 'modelRetryCount']);
    if (typeof input.finishReason === 'string' && reasons.has(input.finishReason)) diagnostics.finishReason = input.finishReason;
    if (Array.isArray(input.toolNames)) {
        const names = new Set<string>();
        for (const name of input.toolNames) if (diagnosticTools.has(name)) names.add(name);
        if (names.size) diagnostics.toolNames = Array.from(names);
    }
    return diagnostics;
}

export function safeUsageJson(value: unknown): Record<string, unknown> | null {
    const input = data(value);
    const result: Record<string, unknown> = counts(input, ['inputTokens', 'outputTokens', 'totalTokens', 'reasoningTokens', 'cachedInputTokens']);
    const inputTokenDetails = counts(input.inputTokenDetails, ['noCacheTokens', 'cacheReadTokens', 'cacheWriteTokens']);
    const outputTokenDetails = counts(input.outputTokenDetails, ['textTokens', 'reasoningTokens']);
    const diagnostics = safeAiDiagnostics(input.diagnostics);
    if (Object.keys(inputTokenDetails).length) result.inputTokenDetails = inputTokenDetails;
    if (Object.keys(outputTokenDetails).length) result.outputTokenDetails = outputTokenDetails;
    if (Object.keys(diagnostics).length) result.diagnostics = diagnostics;
    return Object.keys(result).length ? result : null;
}

export function diagnosticError(error: unknown): string {
    const source = data(error);
    if (source.name === 'AbortError') return 'ABORTED';
    if (source.name === 'TimeoutError') return 'TIMEOUT';
    if (source.name === 'AI_NoObjectGeneratedError' || source.name === 'AI_NoOutputGeneratedError') return 'INVALID_OUTPUT';
    const last = data(source.lastError);
    const code = source.statusCode ?? source.code ?? data(source.error).code ?? last.statusCode ?? last.code;
    return diagnosticErrorCode(code) ?? 'MODEL_ERROR';
}

export function isDiagnosticTool(name: string): boolean {
    return diagnosticTools.has(name);
}
