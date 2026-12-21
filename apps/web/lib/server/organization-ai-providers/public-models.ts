import 'server-only';
import { z } from 'zod';
import { getGlobalAiProviderStatusFromEnv } from '@dory/ee/ai/organization-ai-providers';
import { getAiProviderModelOptions, isAiProviderAvailable } from '@dory/ee/ai/provider-options';
import { cloudflareWorkModels, isCloudflareProvider, unavailableCloudRoutes } from '@/lib/ai/model/cloudflare-work-catalog';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';

const names = z.array(z.string().trim().min(1).max(200)).max(1000);

export async function publicHostedModelNames(): Promise<string[]> {
    const system = getGlobalAiProviderStatusFromEnv();
    if (!system.configured) return [];
    if (!isCloudflareProvider(system.provider)) {
        if (!isAiProviderAvailable(system.provider)) return [];
        // Never publish a custom deployment ID as a model name.
        const model = getAiProviderModelOptions(system.provider).find(option => option.value === system.model);
        return model ? [model.label] : [];
    }

    // A null base omits private gateway defaults. Never load workspace overrides.
    const catalog = await cloudflareWorkModels(null);
    // Feature the deployment default only if the public catalog already includes it.
    catalog.sort((a, b) => Number(b.id === system.model) - Number(a.id === system.model));
    // Give different model families a place in the collapsed preview.
    const families = new Set<string>();
    const preview: string[] = [];
    const rest: string[] = [];
    for (const model of catalog) {
        if (model.supportsTools === false || unavailableCloudRoutes.has(model.id)) continue;
        const label = model.label.trim();
        if (!label || label.length > 200) continue;
        if (families.has(model.family)) rest.push(label);
        else preview.push(label);
        families.add(model.family);
    }
    return Array.from(new Set([...preview, ...rest]));
}

export async function fetchPublicModelNames(signal: AbortSignal): Promise<string[]> {
    const base = getCloudApiBaseUrl();
    if (!base) return [];
    try {
        // The public catalog needs no account, installation, consent or workspace headers.
        const response = await fetch(new URL('/api/ai/guest/models', base), {
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
        });
        if (!response.ok) return [];
        const result = names.safeParse((await response.json())?.models);
        return result.success ? Array.from(new Set(result.data)) : [];
    } catch {
        return [];
    }
}
