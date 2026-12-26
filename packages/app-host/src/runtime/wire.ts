import { serialize } from 'node:v8';
import { MAX_MESSAGE, authorizeCall, type Features, type ParsedCall } from '@getdory/app-protocol';

const codes = new Set([
    'DRIVER_UNAVAILABLE',
    'DRIVER_INCOMPATIBLE',
    'DRIVER_CRASHED',
    'DRIVER_TIMEOUT',
    'DRIVER_STOPPED',
    'DRIVER_ERROR',
    'AUTH_FAILED',
    'NETWORK_UNREACHABLE',
    'TLS_FAILED',
    'QUERY_TIMEOUT',
    'INVALID_QUERY',
    'CURSOR_EXPIRED',
    'CREDENTIALS_UNAVAILABLE',
    'SQL_ERROR',
    'REMOTE_SERVER_INCOMPATIBLE',
    'SQL_READ_ONLY',
    'SQL_OUTCOME_UNKNOWN',
    'ACCESS_DENIED',
    'RESULT_ROW_TOO_LARGE',
    'RESULT_SCHEMA_TOO_LARGE',
    'DIRECTORY_NOT_FOUND',
    'DIRECTORY_DENIED',
    'INVALID_DIRECTORY',
    'SESSION_CLOSED',
    'INVALID_REQUEST',
    'FORBIDDEN',
    'CANCELLED',
    'MESSAGE_TOO_LARGE',
    'RERANK_TEXT_MISSING',
]);

// Native errors often include the database path, loader paths or query arguments.
export function errorCode(error: unknown, fallback = 'DRIVER_ERROR') {
    const code = error instanceof Error ? error.message : error;
    if (typeof code === 'string' && codes.has(code)) return code;
    const errno = error instanceof Error && 'code' in error && error.code;
    if (errno === 'EACCES' || errno === 'EPERM') return 'DIRECTORY_DENIED';
    if (errno === 'ENOENT' || errno === 'ENOTDIR') return 'DIRECTORY_NOT_FOUND';
    return fallback;
}

export function checkSize(value: unknown) {
    let length: number;
    try {
        length = serialize(value).byteLength;
    } catch {
        throw new Error('INVALID_REQUEST');
    }
    if (length > MAX_MESSAGE) throw new Error('MESSAGE_TOO_LARGE');
}

export function checkedCall(features: Features, input: unknown, nativeConsole = false, workWrite = false): ParsedCall {
    checkSize(input);
    try {
        return authorizeCall(features, input, nativeConsole, workWrite);
    } catch (error) {
        throw new Error(errorCode(error, 'INVALID_REQUEST'));
    }
}
