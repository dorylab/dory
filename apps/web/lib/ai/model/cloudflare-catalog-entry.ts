import { needsOpenAIResponses } from './openai-responses';

/** Fields shared by Cloudflare's account API and the public cloudflare-docs catalog. */
export type CloudflareWorkModel = { id: string; label: string; family: string; api?: 'catalog'; supportsTools?: false };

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

function supportsTools(schema: unknown, responses: boolean, inherited: Record<string, unknown> = {}): boolean {
    const node = object(schema);
    const props = { ...inherited, ...object(node.properties) };
    if ((props.messages || (responses && props.input)) && props.stream && props.tools) return true;
    return [node.anyOf, node.oneOf].some(branches => Array.isArray(branches) && branches.some(branch => supportsTools(branch, responses, props)));
}

export function catalogEntry(value: unknown, known?: CloudflareWorkModel, includeUnsupported = false): CloudflareWorkModel | null {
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
    const responses = needsOpenAIResponses(id);
    const formats = Array.isArray(row.request_formats) ? row.request_formats : [];
    const supported = formats.includes('chat-completions') || (responses && formats.includes('responses'));
    if (Array.isArray(row.request_formats) && !supported) return null;
    const schema = object(row.schema).input;
    const toolProperty = properties.find(p => p.property_id === 'function_calling')?.value;
    // Several Workers AI entries share a generic schema with a tools field even
    // though the model does not advertise function calling.
    const advertisesTools = toolProperty === 'true' || toolProperty === true || object(row.metadata)['Function Calling'] === 'Yes';
    const incompatibleSchema = Boolean(schema && !supportsTools(schema, responses));
    if (incompatibleSchema && !known) return null;
    const noTools =
        incompatibleSchema ||
        toolProperty === 'false' ||
        toolProperty === false ||
        object(row.metadata)['Function Calling'] === 'No' ||
        (worker && !advertisesTools && (properties.length > 0 || known?.supportsTools === false));
    if (noTools && !includeUnsupported) return null;
    const declaresTools = worker ? advertisesTools : Array.isArray(row.tags) && row.tags.includes('Function Calling') && supported;
    if (!schema && !known && (!task || (!declaresTools && !noTools))) return null;
    const parts = id.split('/');
    const author = worker ? parts[2] : parts[0];
    const label = worker ? parts.slice(3).join('/') : typeof row.name === 'string' ? row.name : (known?.label ?? id);
    return {
        id,
        label,
        ...(noTools ? { supportsTools: false as const } : {}),
        family: families[author] ?? author,
        ...(!worker && author !== 'openai' ? { api: 'catalog' as const } : {}),
    };
}
