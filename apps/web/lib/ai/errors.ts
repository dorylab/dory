export function isMissingAiEnvError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return (
        message.includes('DORY_AI_API_KEY') ||
        message.includes('DORY_AI_CF_AIG_TOKEN') ||
        message.includes('DORY_AI_CF_ACCOUNT_ID') ||
        message.includes('DORY_AI_CF_GATEWAY') ||
        message.includes('DORY_AI_URL') ||
        message.includes('MISSING_AI_ENV')
    );
}

export function cloudflareWorkError(model: string, error: unknown) {
    const cause = error instanceof Error ? error : null;
    const call = cause as (Error & { statusCode?: number; responseBody?: string }) | null;
    let message = cause?.message || 'Request failed';
    if (call?.responseBody) {
        try {
            const payload = JSON.parse(call.responseBody);
            const detail = payload.errors?.[0]?.message ?? payload.error?.[0]?.message ?? payload.error?.message ?? payload.message;
            if (typeof detail === 'string') message = detail;
        } catch {
            // Keep the SDK message when an upstream error has no JSON body.
        }
    }
    return ['Cloudflare Gateway', model, call?.statusCode, message.slice(0, 400)].filter(Boolean).join(' · ');
}
