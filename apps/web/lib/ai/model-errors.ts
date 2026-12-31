import { APICallError } from '@ai-sdk/provider';
import { AiGatewayDoesNotExist, AiGatewayUnauthorizedError } from 'ai-gateway-provider';

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
    return value && typeof value === 'object' ? (value as Fields) : {};
}

function parseBody(body: unknown) {
    if (typeof body !== 'string') return fields(body);
    try {
        return fields(JSON.parse(body));
    } catch {
        return {};
    }
}

function safeMessage(value: string) {
    return value
        .replace(/https?:\/\/[^\s"']+/gi, '[url]')
        .replace(/\b(?:bearer\s+|sk-)[\w.\-+/=]+/gi, '[redacted]')
        .replace(/\b(?:authorization|cookie|api[-_ ]?key|token|secret)\b["']?\s*[:=]\s*.*/gi, '[redacted]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);
}

function status(value: unknown) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined;
}

function retryDelay(value: unknown) {
    if (typeof value !== 'string') return undefined;
    if (/^\d{1,9}$/.test(value)) return value;
    const date = Date.parse(value);
    return Number.isFinite(date) ? new Date(date).toUTCString() : undefined;
}

// Only forward allowlisted fields. SDK errors can include credentials, request bodies and full prompts.
export function modelErrorDetails(error: unknown) {
    const outer = fields(error);
    // The gateway SDK converts these specific HTTP failures to bare Error subclasses.
    const cause = outer.lastError ?? error;
    const call = fields(cause);
    const gateway = cause instanceof AiGatewayUnauthorizedError ? { status: 401, code: 2009 } : cause instanceof AiGatewayDoesNotExist ? { status: 400, code: 2001 } : undefined;
    const payload = parseBody(call.responseBody ?? call.data ?? call);
    const detail = fields(fields(payload.errors)[0] ?? fields(payload.error)[0] ?? payload.error ?? payload);
    const rawCode = detail.code ?? call.code ?? gateway?.code;
    const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : '';
    const statusCode = status(call.statusCode) ?? status(call.status) ?? status(detail.statusCode) ?? status(detail.status) ?? gateway?.status;
    const headers = call.responseHeaders;
    const retryAfter = retryDelay(
        call.retryAfter ?? (headers instanceof Headers ? headers.get('retry-after') : (fields(headers)['retry-after'] ?? fields(headers)['Retry-After'])),
    );
    const plainText = typeof call.responseBody === 'string' && !/^\s*(?:<|\{|\[)/.test(call.responseBody) ? call.responseBody : null;
    const fallback = call.message === call.responseBody && !plainText ? undefined : call.message;
    const message = [detail.message, payload.message, payload.error, plainText, fallback, error].find((value): value is string => typeof value === 'string' && !!value.trim());
    return {
        message: /^AI_GUEST_[A-Z_]+$/.test(code) ? code : (message && !/^\s*</.test(message) && safeMessage(message)) || 'Cloud model request failed',
        statusCode,
        code: /^[\w.-]{1,80}$/.test(code) ? code : undefined,
        retryAfter,
    };
}

export function modelErrorResponse(error: unknown) {
    const { message, statusCode, code, retryAfter } = modelErrorDetails(error);
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    if (code) headers.set('x-dory-model-error-code', code);
    if (retryAfter) headers.set('retry-after', retryAfter);
    // Retain plain text for already installed desktop clients.
    return new Response(statusCode || code ? message : 'Cloud model request failed', { status: statusCode ?? 500, headers });
}

export function mentionsResponseFormat(detail: string) {
    return /response[_ -]?format|json[_ -]?(?:object|schema)|structured[_ -]?output|text\.format/i.test(detail);
}

// Older cloud servers collapse HTTP errors to 500. Classify their exact reason phrases
// without inventing a different HTTP status or treating every 429 as exhausted quota.
export function modelErrorKind(error: unknown) {
    const { message, statusCode, code } = modelErrorDetails(error);
    const detail = [code, message].join(' ');
    if (statusCode === 402 || /insufficient_quota|quota[_ -]exceeded|exceeded your current quota|insufficient[_ -]balance|credits[_ -]exhausted|余额不足/i.test(detail))
        return 'quota';
    if (
        statusCode === 401 ||
        statusCode === 403 ||
        /^(?:unauthorized|forbidden)$/i.test(message) ||
        /^(?:invalid_api_key|permission_denied|access_denied|authentication_error)$/i.test(code ?? '')
    )
        return 'access-denied';
    if (statusCode === 429 || /too many requests|rate[ _-]?limit/i.test(detail)) return 'rate-limit';
    if (statusCode === 404 || statusCode === 410 || /^(?:gone|not found)$/i.test(message) || /model.?not.?found|model does not exist|model .*has been deprecated/i.test(detail))
        return 'unavailable';
    if (/tools? (?:are |is )?not supported|does not support (?:tools|function calling)/i.test(detail)) return 'unsupported-tools';
    if (
        statusCode === 400 ||
        statusCode === 422 ||
        /^bad request$/i.test(message) ||
        (statusCode === 500 && mentionsResponseFormat(detail) && /unsupported|not support|invalid schema|unknown parameter/i.test(detail))
    )
        return 'invalid-request';
    return null;
}

// Preserve the SDK's retry contract while keeping provider request bodies, URLs and credentials off the wire.
export function modelCallError(value: unknown, url: string, allowRetry = true) {
    const details = modelErrorDetails(value);
    const { message, statusCode, retryAfter, code } = details;
    const kind = modelErrorKind(details);
    const transient = kind === 'rate-limit' || (kind === null && statusCode != null && (statusCode === 408 || statusCode === 409 || statusCode >= 500));
    const error = new APICallError({
        message,
        url,
        requestBodyValues: undefined,
        statusCode,
        responseHeaders: retryAfter ? { 'retry-after': retryAfter } : undefined,
        isRetryable: allowRetry && transient && !/^(?:AI_GUEST_|MISSING_AI_ENV|WORK_MODEL_UNAVAILABLE)/.test(code ?? message),
    });
    return Object.assign(error, { code, retryAfter });
}

export function cloudflareWorkError(model: string, error: unknown) {
    const { message, statusCode, code, retryAfter } = modelErrorDetails(error);
    return ['Cloudflare Gateway', model, statusCode, code, message, retryAfter && 'Retry-After: ' + retryAfter].filter(Boolean).join(' · ');
}
