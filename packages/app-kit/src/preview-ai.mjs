import { crc32 } from 'node:zlib';
import { aiAuthorizeSchema } from '@getdory/app-protocol';

// In-process fixtures only. Preview never resolves a provider or opens a network connection.
const models = [
    { id: 'preview-words', name: 'CRC32 words', model: 'crc32-words-64', dimensions: 64, purpose: 'embedding' },
    { id: 'preview-rerank', name: 'Term overlap', model: 'term-overlap', purpose: 'rerank' },
].map(model => ({ ...model, provider: 'Dory Preview', isDefault: true, revision: 'v1' }));

const terms = text => text.toLowerCase().split(/\s+/);

function embed(text) {
    const vector = Array(64).fill(0);
    for (const term of terms(text)) vector[crc32(Buffer.from(term)) % vector.length]++;
    const length = Math.hypot(...vector);
    return vector.map(value => value / length);
}

function scope(viewId, input) {
    return JSON.stringify([viewId, input.modelId, input.revision, input.table, input.version, input.column, input.fields]);
}

export function previewAi() {
    const grants = new Map();
    return {
        clear: () => grants.clear(),
        authorize(viewId, permissions, params) {
            const parsed = aiAuthorizeSchema.safeParse(params);
            if (!parsed.success) throw Error('INVALID_REQUEST');
            const input = parsed.data;
            const permission = input.purpose === 'embedding' ? 'ai.embed' : 'ai.rerank';
            if (!permissions?.includes(permission) || !models.some(m => m.id === input.modelId && m.purpose === input.purpose && m.revision === input.revision)) return false;
            if (grants.size >= 256) grants.delete(grants.keys().next().value);
            grants.set(scope(viewId, input), input.candidateK ?? 1);
            return true;
        },
        async run(viewId, method, input, project) {
            if (method === 'ai.listModels') return models;
            const limit = grants.get(scope(viewId, input));
            if (!limit) throw Error('FORBIDDEN');
            if (method === 'ai.embed') return embed(input.text);
            if (method !== 'ai.rerank' || input.rowIds.length > limit) throw Error('FORBIDDEN');
            const { table, version, rowIds, fields } = input;
            const rows = await project({ table, version, rowIds, fields });
            if (!Array.isArray(rows) || rows.length !== rowIds.length) throw Error('INVALID_OUTPUT');
            const query = new Set(terms(input.text.trim()));
            let total = 0;
            return Array.from(rows, (doc, index) => {
                if (typeof doc !== 'string' || !doc.trim()) throw Error('RERANK_TEXT_MISSING');
                const bytes = Buffer.byteLength(doc);
                total += bytes;
                if (bytes > 4096 || total > 512 * 1024) throw Error('MESSAGE_TOO_LARGE');
                const document = new Set(terms(doc));
                const score = query.intersection(document).size / query.size;
                return { index, score };
            }).sort((a, b) => b.score - a.score || a.index - b.index);
        },
    };
}
