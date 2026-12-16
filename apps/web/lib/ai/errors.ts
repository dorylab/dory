import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';

// The AI SDK may put the entire HTTP response in Error.message or responseBody.
// Inspect only known envelope fields, never arbitrary request or provider data.
function errorFields(error: unknown, depth = 0): string[] {
    if (!error || depth > 5) return [];
    if (typeof error === 'string') {
        const text = error.trim();
        if (!text.startsWith('{') && !text.startsWith('[')) return [text];
        try {
            return errorFields(JSON.parse(text), depth + 1);
        } catch {
            return [];
        }
    }
    if (typeof error !== 'object' || Array.isArray(error)) return [];
    const value = error as Record<string, unknown>;
    return ['message', 'error', 'code', 'responseBody', 'cause'].flatMap(key => errorFields(value[key], depth + 1));
}

function missingEnv(text: string) {
    return text === 'MISSING_AI_ENV' || /\bDORY_AI_(?:API_KEY|CF_AIG_TOKEN|CF_ACCOUNT_ID|CF_GATEWAY|URL) is required\b/.test(text);
}

export function isMissingAiEnvError(error: unknown) {
    return errorFields(error).some(missingEnv);
}

export function isAiConsentError(error: unknown) {
    return errorFields(error).includes('AI_GUEST_CONSENT_REQUIRED');
}

export function isAiSetupError(error: unknown) {
    return errorFields(error).some(text => text === WORK_MODEL_UNAVAILABLE || missingEnv(text));
}

export function aiErrorMessage(error: unknown): string {
    const fields = errorFields(error);
    if (fields.some(text => text === WORK_MODEL_UNAVAILABLE || missingEnv(text))) return '';
    return fields.find(text => text.startsWith('AI_GUEST_')) ?? fields.find(text => !/^[A-Z][A-Z0-9_]+$/.test(text) && !/^<(?:!doctype|html)\b/i.test(text)) ?? '';
}
