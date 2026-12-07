/** Fields shared by Cloudflare's account API and the public cloudflare-docs catalog. */
export type CloudflareWorkModel = { id: string; label: string; family: string; api?: 'catalog' };

const families: Record<string, string> = {
    moonshotai: 'Kimi · Moonshot AI',
    'z-ai': 'GLM · Z.ai',
    'zai-org': 'GLM · Z.ai',
    minimax: 'MiniMax',
    openai: 'OpenAI',
    anthropic: 'Claude · Anthropic',
    alibaba: 'Qwen · Alibaba',
    qwen: 'Qwen · Alibaba',
    google: 'Google',
    meta: 'Meta',
    'deepseek-ai': 'DeepSeek',
    deepseek: 'DeepSeek',
    mistralai: 'Mistral',
    mistral: 'Mistral',
    xai: 'xAI',
};

function object(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function supportsChat(schema: unknown, inherited: Record<string, unknown> = {}): boolean {
    const node = object(schema);
    const props = { ...inherited, ...object(node.properties) };
    if (props.messages && props.stream && props.tools) return true;
    return [node.anyOf, node.oneOf].some(branches => Array.isArray(branches) && branches.some(branch => supportsChat(branch, props)));
}

export function catalogEntry(value: unknown, known?: CloudflareWorkModel): CloudflareWorkModel | null {
    const row = object(value);
    if (row.deprecated || row.private || (Array.isArray(row.tags) && row.tags.some(tag => /^deprecated$/i.test(String(tag))))) return null;
    const worker = typeof row.name === 'string' && row.name.startsWith('@cf/');
    const id = worker ? 'workers-ai/' + row.name : row.model_id;
    if (typeof id !== 'string' || !id.includes('/')) return null;
    const properties = Array.isArray(row.properties) ? row.properties.map(object) : [];
    const sunset = properties.find(p => p.property_id === 'planned_deprecation_date')?.value;
    if (typeof sunset === 'string' && Date.parse(sunset) <= Date.now()) return null;
    const task = worker ? object(row.task).name : row.task;
    if (task && task !== 'Text Generation') return null;
    if (Array.isArray(row.request_formats) && !row.request_formats.includes('chat-completions')) return null;
    const schema = object(row.schema).input;
    const toolProperty = properties.find(p => p.property_id === 'function_calling')?.value;
    if (toolProperty === 'false' || object(row.metadata)['Function Calling'] === 'No') return null;
    const declaresTools = worker
        ? toolProperty === 'true'
        : Array.isArray(row.tags) && row.tags.includes('Function Calling') && Array.isArray(row.request_formats) && row.request_formats.includes('chat-completions');
    if (schema ? !supportsChat(schema) : !known && !declaresTools) return null;
    if (!schema && !task && !known) return null;
    const parts = id.split('/');
    const author = worker ? parts[2] : parts[0];
    const label = worker ? parts.slice(3).join('/') : typeof row.name === 'string' ? row.name : (known?.label ?? id);
    return { id, label, family: families[author] ?? author, ...(!worker && author !== 'openai' ? { api: 'catalog' as const } : {}) };
}
