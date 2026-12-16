import 'server-only';

import { createHmac, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { DBService } from '@dory/database';
import { getRuntimeForServer } from '@dory/shared/runtime';

const errors = {
    AI_GUEST_QUOTA_EXCEEDED: 429,
    AI_GUEST_RATE_LIMITED: 429,
    AI_GUEST_CONCURRENCY: 429,
    AI_GUEST_AUTH_REQUIRED: 401,
    AI_GUEST_UNAVAILABLE: 503,
    AI_GUEST_DUPLICATE_REQUEST: 409,
    AI_GUEST_INPUT_TOO_LARGE: 413,
};

export class GuestTrialError extends Error {
    readonly status: number;
    constructor(
        readonly code: keyof typeof errors,
        readonly retryAfter?: number,
        readonly resetAt?: string,
    ) {
        super(code);
        this.name = 'GuestTrialError';
        this.status = errors[code];
    }
}

export function guestTrialErrorResponse(error: GuestTrialError): Response;
export function guestTrialErrorResponse(error: unknown): Response | null;
export function guestTrialErrorResponse(error: unknown): Response | null {
    if (!(error instanceof GuestTrialError)) return null;
    const { code, status, retryAfter, resetAt } = error;
    const headers = new Headers({ 'cache-control': 'no-store', 'x-dory-model-error-code': code });
    if (retryAfter) headers.set('retry-after', String(retryAfter));
    return Response.json({ code, message: code, retryAfter, resetAt }, { status, headers });
}

export function guestTrialEnabled() {
    return (getRuntimeForServer() ?? 'web') === 'web' && process.env.DORY_GUEST_AI_ENABLED === 'true';
}

export function hashIdentifier(domain: string, value: string): string {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (!secret?.trim()) throw new GuestTrialError('AI_GUEST_UNAVAILABLE');
    return createHmac('sha256', secret)
        .update('guest-ai:' + domain + '\0')
        .update(value)
        .digest('hex');
}

export function installationHash(headers: Headers, userId?: string) {
    const installation = headers.get('x-dory-guest-installation');
    // Existing cloud guests still have a server-issued identity. No header can
    // switch off subject or network limits.
    if (installation === null && userId) return hashIdentifier('session-installation', userId);
    if (!installation || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(installation)) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
    return hashIdentifier('installation', installation.toLowerCase());
}

export function tokenHash(headers: Headers) {
    const token = headers.get('x-dory-guest-token');
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
    return hashIdentifier('token', token);
}

// Only trust the header rewritten by our ingress. For direct/local traffic
// without a trusted ingress the fallback is one shared network budget.
export function networkHash(headers: Headers) {
    const trusted = process.env.DORY_GUEST_AI_TRUSTED_IP_HEADER?.trim() || (process.env.VERCEL === '1' ? 'x-vercel-forwarded-for' : '');
    const address = trusted && headers.get(trusted)?.split(',')[0].trim();
    return hashIdentifier('network', address && isIP(address) ? address.toLowerCase() : 'unknown');
}

function positive(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 1_000_000_000 ? parsed : fallback;
}

export function guestLimits(env = process.env) {
    return {
        dailyTokens: positive(env.DORY_GUEST_AI_DAILY_TOKENS, 500_000),
        requestsPerMinute: positive(env.DORY_GUEST_AI_REQUESTS_PER_MINUTE, 10),
        concurrency: positive(env.DORY_GUEST_AI_CONCURRENCY, 2),
        networkDailyTokens: positive(env.DORY_GUEST_AI_NETWORK_DAILY_TOKENS, 1_000_000),
        networkRequestsPerMinute: positive(env.DORY_GUEST_AI_NETWORK_REQUESTS_PER_MINUTE, 100),
    };
}

// Reserve space for the whole request (including tool schemas) ahead of
// dispatch. Actual counts from the provider replace this approximation.
function estimateInput(input: unknown) {
    const json = JSON.stringify(input) || '';
    if (json.length > 500_000) throw new GuestTrialError('AI_GUEST_INPUT_TOO_LARGE');
    let sixths = 0;
    for (const char of json) sixths += char.charCodeAt(0) < 128 ? 2 : 9;
    return 64 + Math.ceil(sixths / 6);
}

type Usage = { inputTokens?: number; outputTokens?: number; totalTokens?: number };
export type GuestReservation = {
    maxOutputTokens: number;
    settle(usage?: Usage): Promise<void>;
};
type GuestIdentity = { kind: 'session'; userId: string } | { kind: 'credential'; userId?: never; credentialHash: string };
export type GuestTrial = {
    subject: string;
    kind: GuestIdentity['kind'];
    userId?: string;
    reserve(input: { input: unknown; maxOutputTokens?: number; requestId?: string }): Promise<GuestReservation>;
};

function count(value?: number) {
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000 ? value : undefined;
}

function usageTokens(usage: Usage | undefined, reservedInput: number, reservedOutput: number) {
    const total = count(usage?.totalTokens);
    const input = count(usage?.inputTokens);
    const output = count(usage?.outputTokens);
    if (total === undefined) return { inputTokens: input ?? reservedInput, outputTokens: output ?? reservedOutput };
    const inputTokens = input ?? (output === undefined ? Math.min(total, reservedInput) : Math.max(0, total - output));
    return { inputTokens, outputTokens: Math.max(0, total - inputTokens, output ?? 0) };
}

export function createGuestTrial(db: DBService['guestAi'], identity: GuestIdentity, installation: string, network: string): GuestTrial {
    const subject = identity.kind === 'session' ? hashIdentifier('user', identity.userId) : hashIdentifier('local', installation);
    return {
        subject,
        kind: identity.kind,
        userId: identity.userId,
        async reserve({ input, maxOutputTokens, requestId }) {
            const limits = guestLimits();
            const inputTokens = estimateInput(input);
            if (inputTokens >= limits.dailyTokens) throw new GuestTrialError('AI_GUEST_INPUT_TOO_LARGE');
            const createdAt = new Date();
            const requestHash = hashIdentifier('request', subject + ':' + (requestId || randomUUID()));
            const result = await db.reserve(
                {
                    subject,
                    installation,
                    network,
                    requestHash,
                    createdAt,
                    inputTokens,
                    outputTokens: Math.min(8192, count(maxOutputTokens) || 4096),
                },
                limits,
                identity.kind === 'credential' ? identity.credentialHash : undefined,
            );

            switch (result.status) {
                case 'invalid':
                    throw new GuestTrialError('AI_GUEST_AUTH_REQUIRED');
                case 'busy':
                    throw new GuestTrialError('AI_GUEST_CONCURRENCY', 5);
                case 'rate':
                    throw new GuestTrialError('AI_GUEST_RATE_LIMITED', 60);
                case 'duplicate':
                    throw new GuestTrialError('AI_GUEST_DUPLICATE_REQUEST');
                case 'quota': {
                    const reset = new Date(createdAt);
                    reset.setUTCHours(24, 0, 0, 0);
                    throw new GuestTrialError('AI_GUEST_QUOTA_EXCEEDED', Math.ceil((reset.getTime() - createdAt.getTime()) / 1000), reset.toISOString());
                }
                case 'ok':
                    return {
                        maxOutputTokens: result.outputTokens,
                        settle: usage => db.settle(requestHash, usageTokens(usage, inputTokens, result.outputTokens)),
                    };
            }
        },
    };
}
