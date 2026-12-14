// Run from apps/web with yarn models:check [--live]. No credentials are used for offline fixtures.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AI_PROVIDER_OPTIONS, isLocalAiAgentProvider } from '@dory/ee/ai/provider-options';
import { createDoryCloudProxyLanguageModel } from '../../lib/ai/agents/cloud-proxy-model';
import { cloudflareWorkModels, describeCloudflareWorkModel, isCloudflareProvider } from '../../lib/ai/model/cloudflare-work-catalog';
import type { WorkModelCatalog } from '../../lib/work-documents/model-selection';
import { adapter, classify, eligible, offline, probe, routes, type Route } from './probe';

type Outcome = Awaited<ReturnType<typeof probe>>;
type Case = Route & { account?: string; configId?: string; blocked?: string };
const env = process.env;
const live = process.argv.includes('--live');
const output = env.DORY_CHECK_DIR || '.tmp/model-check';
const configured = env.DORY_AI_PROVIDER?.trim().toLowerCase() ?? '';
const provider = isCloudflareProvider(configured) ? 'cloudflare' : configured;
const apiKey = (provider === 'cloudflare' ? env.DORY_AI_CF_AIG_TOKEN : undefined) || env.DORY_AI_API_KEY;
const origin = env.DORY_CHECK_ORIGIN;
const headers = env.DORY_CHECK_COOKIE ? { cookie: env.DORY_CHECK_COOKIE } : undefined;

async function inventory(notes: string[]) {
    const rows: Case[] = routes();
    function add(entry: Case) {
        // Do not lose a direct credential when the workspace also offers the same model.
        const separate = entry.account && entry.provider === provider && apiKey;
        const existing = !separate && rows.find(row => row.provider === entry.provider && row.model === entry.model && !row.account);
        if (existing) Object.assign(existing, entry);
        else rows.push(entry);
    }
    if (provider && env.DORY_AI_MODEL && eligible(env.DORY_AI_MODEL) && !isLocalAiAgentProvider(provider)) {
        const model = env.DORY_AI_MODEL;
        add({ provider, model, catalog: provider === 'cloudflare' && describeCloudflareWorkModel({ id: model, label: model }).api === 'catalog' });
    }
    if (live && apiKey && provider === 'cloudflare') {
        const models = await cloudflareWorkModels(env.DORY_AI_MODEL ?? '');
        const available = new Set(models.map(item => item.id));
        for (const row of rows) if (row.provider === provider && !available.has(row.model)) row.blocked = 'not-in-account-catalog';
        for (const item of models)
            if (eligible(item.id, item.label))
                add({ provider, model: item.id, catalog: item.api === 'catalog', blocked: item.supportsTools === false ? 'unsupported-tools' : undefined });
    }
    if (!live || !origin) {
        if (live) notes.push('Work catalog unavailable without an authenticated Dory origin. Only matching provider credentials can be exercised.');
        return rows;
    }
    const url = new URL('/api/data-agent?view=ai-models', origin);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('HTTPS required');
    try {
        const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (!response.ok) {
            notes.push('Work catalog HTTP ' + response.status);
            return rows;
        }
        const data: WorkModelCatalog = await response.json();
        const configs = new Map<string, string>();
        const seen = new Set<string>();
        for (const option of data.aiModelOptions) {
            const model = option.modelId;
            if (!model || !eligible(model, option.label) || seen.has(JSON.stringify([option.id, model]))) continue;
            seen.add(JSON.stringify([option.id, model]));
            const system = option.id.startsWith('system/');
            const key = system ? option.id.slice(7) : AI_PROVIDER_OPTIONS.find(p => p.label === option.providerLabel?.split(' · ')[0])?.value;
            if (!key || isLocalAiAgentProvider(key)) {
                notes.push('Unidentified or local agent route skipped');
                continue;
            }
            if (!configs.has(option.id)) configs.set(option.id, 'Work ' + (configs.size + 1));
            const gateway = isCloudflareProvider(key);
            add({
                provider: gateway ? 'cloudflare' : key,
                model,
                account: configs.get(option.id),
                configId: option.id,
                catalog: gateway && describeCloudflareWorkModel({ id: model, label: model }).api === 'catalog',
                blocked: option.unavailable ? 'unavailable' : option.supportsTools === false ? 'unsupported-tools' : system ? undefined : 'organization-key-required',
            });
        }
    } catch {
        notes.push('Work catalog could not be read.');
    }
    return rows;
}

async function run() {
    const notes: string[] = [];
    const cases = await inventory(notes);
    const baseline: { results: (Route & { offline: Outcome | null })[] } | undefined = env.DORY_CHECK_BASELINE
        ? JSON.parse(await readFile(env.DORY_CHECK_BASELINE, 'utf8'))
        : undefined;
    const results = [];
    for (const row of cases) {
        const { provider, model, catalog, account } = row;
        const before = baseline?.results.find(item => item.provider === provider && item.model === model)?.offline?.status;
        const test = await offline(row).catch(() => null);
        results.push({ provider, model, catalog, account, before, offline: test, live: null as Outcome | null, skipped: live ? 'missing-credentials' : 'offline-only' });
    }
    const stopped = new Map<string, string>();
    if (live)
        for (const [index, row] of cases.entries()) {
            const result = results[index];
            const scope = row.account ? 'work' : row.provider;
            const blocked = stopped.get(scope) || row.blocked;
            if (blocked) {
                result.skipped = blocked;
                continue;
            }
            if (!row.account && (row.provider !== provider || !apiKey)) continue;
            if (result.offline?.status !== 'pass') {
                result.skipped = 'offline-failure';
                continue;
            }
            try {
                const model = row.account
                    ? createDoryCloudProxyLanguageModel({ baseUrl: origin!, headers, model: row.model, role: 'chat', workModelConfigId: row.configId })
                    : adapter(row, apiKey!, env.DORY_AI_URL);
                result.live = await probe(model);
                result.skipped = '';
                if (result.live.status === 'quota') stopped.set(scope, 'quota-stop');
                if (result.live.status === 'rate-limit') stopped.set(scope, 'rate-limit-stop');
            } catch (error) {
                result.skipped = 'configuration-' + classify(error);
            }
            console.log(row.provider, row.model, result.live?.status ?? result.skipped);
        }
    const passed = results.filter(row => row.offline?.status === 'pass').length;
    const actual = results.filter(row => row.live);
    const compared = results.filter(row => row.before);
    const summary = [
        ...(compared.length ? ['Baseline on matched routes: ' + compared.filter(row => row.before === 'pass').length + '/' + compared.length] : []),
        'Offline protocol checks: ' + passed + '/' + results.length,
        actual.length
            ? 'Live tool round trips: ' +
              actual.filter(row => row.live?.status === 'pass').length +
              '/' +
              actual.length +
              ' passed, ' +
              (results.length - actual.length) +
              ' untested.'
            : 'No live checks performed.',
        ...notes,
    ];
    const markdown = [
        '# Dory non-GPT model checks',
        '',
        ...summary.map(line => '- ' + line),
        '',
        'Offline uses scripted provider responses. Live checks require a streamed answer containing a random value returned only by the tool. A dash means untested.',
        '',
        '| Route | Model | Before (offline) | Offline | Live text | Tool | Returned code | Live status |',
        '|---|---|---|---|---|---|---|---|',
        ...results.map(
            row =>
                '| ' +
                [
                    row.account ? row.account + ' / ' + row.provider : row.catalog ? 'Cloudflare Catalog' : row.provider,
                    row.model,
                    row.before ?? '—',
                    row.offline?.status ?? 'configuration-error',
                    ...[row.live?.text, row.live?.tool, row.live?.returned].map(flag => (flag === undefined ? '—' : flag ? 'yes' : 'no')),
                    row.live?.status ?? row.skipped,
                ].join(' | ') +
                ' |',
        ),
    ];
    await mkdir(output, { recursive: true });
    const name = join(output, live ? 'live' : 'offline');
    await writeFile(name + '.md', markdown.join('\n') + '\n');
    await writeFile(name + '.json', JSON.stringify({ summary, results }, null, 2) + '\n');
    console.log(summary.join('\n'));
    if (passed !== results.length || (live && (!actual.length || actual.some(row => row.live?.status !== 'pass')))) process.exitCode = 1;
}
run().catch(() => {
    console.error('Model check aborted. Verify configuration and output directory.');
    process.exitCode = 1;
});
