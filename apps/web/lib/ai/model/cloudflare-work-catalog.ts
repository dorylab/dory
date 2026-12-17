import { createHash } from 'node:crypto';
import { catalogEntry, type CloudflareWorkModel } from './cloudflare-catalog-entry';
import snapshot from './cloudflare-work-models.json';
import { resolveCloudflareConfig, type CloudflareGatewayOptions } from './providers/cloudflare';

export const unavailableCloudRoutes = new Set(['openai/o3', 'openai/o3-mini', 'openai/o4-mini', 'deepseek/deepseek-v4-pro', 'alibaba/qwen3-max']);

export function isCloudflareProvider(provider: string) {
    return provider === 'cloudflare' || provider === 'cloudflare-gateway';
}

// Bundled from cloudflare/cloudflare-docs at 3ffd2189 (src/content/{catalog-models,workers-ai-models}).
// Regenerate with scripts/refresh-cloudflare-work-models.ts.
const bundled: CloudflareWorkModel[] = snapshot.map(row => ({
    id: row.id,
    label: row.label,
    family: row.family,
    ...('api' in row ? { api: 'catalog' as const } : {}),
    ...(row.supportsTools === false ? { supportsTools: false as const } : {}),
}));
const known = new Map(bundled.map(row => [row.id, row]));
export function describeCloudflareWorkModel(model: { id: string; label: string }) {
    return { ...known.get(model.id), ...model };
}
const cache = new Map<string, { expires: number; models: Promise<CloudflareWorkModel[]> }>();

async function readAccountModels(account: string, token: string, workers: boolean) {
    const endpoint = workers ? 'models/search' : 'catalog/models';
    const signal = AbortSignal.timeout(5000);
    const result = new Map<string, CloudflareWorkModel>();
    for (let page = 1; page <= 100; page++) {
        const url = new URL('https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account) + '/ai/' + endpoint);
        url.searchParams.set('page', String(page));
        url.searchParams.set('per_page', '50');
        if (workers) url.searchParams.set('task', 'Text Generation');
        const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal, cache: 'no-store', redirect: 'error' });
        if (!response.ok) throw new Error('Cloudflare catalog unavailable');
        const data = await response.json();
        if (!data.success || !Array.isArray(data.result)) throw new Error('Invalid Cloudflare catalog');
        for (const row of data.result) {
            const model = catalogEntry(row, known.get(workers ? 'workers-ai/' + row?.name : row?.model_id), true);
            if (model) result.set(model.id, model);
        }
        const total = data.result_info?.total_count;
        if (!data.result.length || (typeof total === 'number' ? page * (data.result_info?.per_page || 50) >= total : data.result.length < 50)) return [...result.values()];
    }
    throw new Error('Incomplete Cloudflare catalog');
}

export async function cloudflareWorkModels(baseModel: string | null, options?: CloudflareGatewayOptions): Promise<CloudflareWorkModel[]> {
    const { accountId, gateway, token } = resolveCloudflareConfig(options);
    const key = createHash('sha256')
        .update(JSON.stringify([accountId, gateway, token]))
        .digest('hex');
    let entry = cache.get(key);
    if (!entry || entry.expires <= Date.now()) {
        const models = Promise.all(
            [false, true].map(workers => readAccountModels(accountId, token, workers).catch(() => bundled.filter(row => row.id.startsWith('workers-ai/') === workers))),
        ).then(parts => parts.flat());
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        entry = { expires: Date.now() + 5 * 60_000, models };
        cache.set(key, entry);
    }
    const models = await entry.models;
    const base = models.find(row => row.id === baseModel);
    // An explicitly configured deployment default can also be a private gateway route.
    const customDefault = baseModel && !base && !known.has(baseModel) ? { id: baseModel, label: baseModel, family: '' } : null;
    const first = base ?? customDefault;
    const sorted = models
        .filter(row => row !== first)
        .sort((a, b) => Number(a.supportsTools === false) - Number(b.supportsTools === false) || a.family.localeCompare(b.family) || a.label.localeCompare(b.label));
    return first ? [first, ...sorted] : sorted;
}
