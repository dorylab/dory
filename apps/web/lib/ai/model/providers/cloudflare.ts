import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAiGateway } from 'ai-gateway-provider';
import { createOpenAI as createGatewayOpenAI } from 'ai-gateway-provider/providers/openai';
import { createUnified } from 'ai-gateway-provider/providers/unified';
import { normalizeGatewayBody } from '../cloudflare-compat';
import { needsOpenAIResponses } from '../openai-responses';

export type CloudflareGatewayOptions = {
    accountId?: string;
    gateway?: string;
    apiKey?: string;
    cfAigToken?: string;
    defaultProvider?: string;
    baseURL?: string;
};

type CloudflareGatewayConfig = {
    accountId: string;
    gateway: string;
    token: string;
    defaultProvider: string;
};

function parseGatewayUrl(baseURL?: string | null) {
    if (!baseURL) return null;
    try {
        const url = new URL(baseURL);
        const parts = url.pathname
            .split('/')
            .map(part => part.trim())
            .filter(Boolean);
        const v1Index = parts.findIndex(part => part.toLowerCase() === 'v1');
        if (v1Index < 0) return null;
        const accountId = parts[v1Index + 1];
        const gateway = parts[v1Index + 2];
        if (!accountId || !gateway) return null;
        return { accountId, gateway };
    } catch {
        return null;
    }
}

export function resolveCloudflareConfig(options: CloudflareGatewayOptions = {}): CloudflareGatewayConfig {
    const parsed = parseGatewayUrl(options.baseURL ?? process.env.DORY_AI_URL ?? null);
    const accountId =
        options.accountId ??
        (options.baseURL ? parsed?.accountId : undefined) ??
        process.env.DORY_AI_CF_ACCOUNT_ID ??
        process.env.DORY_AI_CLOUDFLARE_ACCOUNT_ID ??
        parsed?.accountId ??
        '';
    const gateway =
        options.gateway ?? (options.baseURL ? parsed?.gateway : undefined) ?? process.env.DORY_AI_CF_GATEWAY ?? process.env.DORY_AI_CLOUDFLARE_GATEWAY ?? parsed?.gateway ?? '';
    const token = options.cfAigToken ?? options.apiKey ?? process.env.DORY_AI_CF_AIG_TOKEN ?? process.env.DORY_AI_API_KEY ?? '';
    const defaultProvider = options.defaultProvider ?? process.env.DORY_AI_CLOUDFLARE_DEFAULT_PROVIDER ?? 'openai';

    if (!accountId) {
        throw new Error('DORY_AI_CF_ACCOUNT_ID is required (or set DORY_AI_URL with /v1/{account}/{gateway}/compat)');
    }
    if (!gateway) {
        throw new Error('DORY_AI_CF_GATEWAY is required (or set DORY_AI_URL with /v1/{account}/{gateway}/compat)');
    }
    if (!token) {
        throw new Error('DORY_AI_CF_AIG_TOKEN is required');
    }

    return { accountId, gateway, token, defaultProvider };
}

export function createCloudflareGatewayProvider(options: CloudflareGatewayOptions = {}) {
    const { accountId, gateway, token, defaultProvider } = resolveCloudflareConfig(options);
    const aiGateway = createAiGateway({
        accountId,
        gateway,
        apiKey: token,
        // Per-call headers are nested inside the universal endpoint's body.
        // Set the outer gateway's own logging option as well.
        options: { collectLog: false },
    });
    const unified = createUnified({ includeUsage: true, transformRequestBody: normalizeGatewayBody });
    // Let AI Gateway supply upstream credentials.
    const openai = createGatewayOpenAI({ baseURL: 'https://api.openai.com/v1' });

    return {
        chatModel: (modelName: string) => {
            const normalized = modelName.includes('/') ? modelName : `${defaultProvider}/${modelName}`;
            if (needsOpenAIResponses(normalized)) return aiGateway(openai.responses(normalized.slice('openai/'.length)));
            return aiGateway(unified(normalized));
        },
    };
}

/** Route unified catalog IDs through the gateway’s Workers AI endpoint using its existing run token. */
export function cloudflareCatalogChatModel(model: string, options: CloudflareGatewayOptions = {}) {
    const { accountId, gateway, token } = resolveCloudflareConfig(options);
    return createOpenAICompatible({
        name: 'cloudflare-catalog',
        baseURL: 'https://gateway.ai.cloudflare.com/v1/' + encodeURIComponent(accountId) + '/' + encodeURIComponent(gateway) + '/compat',
        headers: { 'cf-aig-authorization': 'Bearer ' + token },
        fetch(input, init) {
            // Desktop proxy headers have already been merged here. Enforce
            // this policy on the actual outbound request, irrespective of case.
            const headers = new Headers(init?.headers);
            headers.set('cf-aig-collect-log', 'false');
            headers.set('cf-aig-collect-log-payload', 'false');
            return fetch(input, { ...init, headers });
        },
        includeUsage: true,
        transformRequestBody: body => {
            // Catalog models such as Kimi require their own sampling defaults.
            const request = normalizeGatewayBody(body);
            delete request.temperature;
            return request;
        },
    }).chatModel('workers-ai/' + model);
}
