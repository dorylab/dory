import { aiModelsSchema, aiEmbedSchema, aiRerankSchema, retrievalModelSchema } from '@getdory/app-protocol';
import { requireOk, size } from '../limits.mjs';

const permissions = {
    'data.scan': 'data.scan',
    'data.query': 'data.read',
    'data.aggregate': 'data.aggregate',
    'catalog.describeTable': 'schema.read',
    'views.list': 'schema.read',
    'kv.get': 'kv.read',
    'kv.list': 'kv.read',
    'kv.set': 'kv.write',
    'kv.delete': 'kv.write',
    'config.get': 'config.read',
    'config.set': 'config.write',
    'ai.listModels': 'ai.models.read',
    'ai.embed': 'ai.embed',
    'ai.rerank': 'ai.rerank',
    'http.request': 'http.request',
    'http.stream': 'http.request',
};

export function createBroker(options, spec, signal, check) {
    const { manifest, operation } = options;
    const { backend } = manifest;
    let iterator,
        count = 0;
    async function dispatch(method, args) {
        if (method === 'http.next') {
            requireOk(iterator);
            return iterator.next();
        }
        requireOk(++count <= 32, 'BACKEND_OPERATION_LIMIT');
        if (method.startsWith('log.') && ['info', 'warn', 'error', 'debug'].includes(method.slice(4))) {
            if (size(args) <= 4096) options.log?.(method, args);
            return null;
        }
        if (method === 'driver.invoke') {
            requireOk(manifest.type === 'datasource' && spec.driverMethods?.includes(args[0]));
        } else {
            const capability =
                method === 'catalog.listTables' ? (manifest.type === 'datasource' ? 'catalog.list' : 'schema.read') : Object.hasOwn(permissions, method) && permissions[method];
            requireOk(capability && spec.permissions.includes(capability));
        }
        if (method.startsWith('ai.')) {
            const list = method === 'ai.listModels';
            if (list && args.length === 0) args = [{}];
            requireOk(list || spec.permissions.includes('data.export'));
            requireOk(method !== 'ai.rerank' || spec.driverMethods?.includes('readRerankFields'));
            const schema = list ? aiModelsSchema : method === 'ai.embed' ? aiEmbedSchema : aiRerankSchema;
            const input = schema.safeParse(args[0]);
            requireOk(args.length === 1 && input.success, 'INVALID_REQUEST');
            const result = await operation(method, [input.data], signal);
            requireOk(Array.isArray(result), 'INVALID_OUTPUT');
            if (list) {
                const parsed = retrievalModelSchema.array().safeParse(result);
                requireOk(parsed.success, 'INVALID_OUTPUT');
                return parsed.data;
            }
            if (method === 'ai.embed') {
                requireOk(result.length > 0 && result.length <= 65536 && result.every(Number.isFinite), 'INVALID_OUTPUT');
                return result;
            }
            const count = input.data.rowIds.length;
            requireOk(result.length === count && new Set(result.map(row => row?.index)).size === count, 'INVALID_OUTPUT');
            return result.map(row => {
                requireOk(Number.isInteger(row?.index) && row.index >= 0 && row.index < count && Number.isFinite(row.score), 'INVALID_OUTPUT');
                return { index: row.index, score: row.score };
            });
        }
        if (method.startsWith('http.')) {
            const [alias, op] = args;
            requireOk(spec.services?.includes(alias) && typeof op === 'string' && Object.hasOwn(backend.services[alias].operations, op));
            requireOk(method !== 'http.stream' || backend.services[alias].operations[op].stream);
            requireOk(spec.permissions.includes('data.export') || options.mock === true);
        }
        const result = await operation(method, args, signal);
        if (method === 'http.stream') {
            requireOk(!iterator, 'INVALID_REQUEST');
            iterator = result[Symbol.asyncIterator]?.() ?? result[Symbol.iterator]();
            return iterator.next();
        }
        return result;
    }
    return {
        async call(method, args) {
            await check();
            requireOk(typeof method === 'string' && Array.isArray(args), 'INVALID_REQUEST');
            const result = await dispatch(method, args);
            await check();
            return result;
        },
        dispose() {
            if (iterator?.return)
                void Promise.resolve()
                    .then(() => iterator.return())
                    .catch(() => {});
        },
    };
}
