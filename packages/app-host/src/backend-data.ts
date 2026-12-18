import { aiRerankSchema, type AiRerank, authorizeCall, connectionCall, type AppSession, type DriverCall, type ConnectionCall } from '@getdory/app-protocol';
export function dataOperation(
    session: AppSession,
    method: string,
    args: unknown[],
    query: (call: ConnectionCall) => Promise<unknown>,
    driver: (call: DriverCall) => Promise<unknown>,
) {
    const [first, second] = args;
    if (session.manifest.type === 'connection') {
        const mapping: Record<string, string> = {
            'data.query': 'query',
            'data.aggregate': 'aggregate',
            'catalog.listTables': 'listTables',
            'catalog.describeTable': 'describeTable',
            'views.list': 'listViews',
        };
        if (!Object.prototype.hasOwnProperty.call(mapping, method)) throw Error('FORBIDDEN');
        return query(connectionCall.parse({ method: mapping[method], params: first ?? {} }));
    }
    const call =
        method === 'catalog.listTables'
            ? { method: 'listTables', params: first ?? {} }
            : method === 'catalog.describeTable'
              ? { method: 'describeTable', params: typeof first === 'string' ? { table: first } : first }
              : method === 'data.scan'
                ? { method: 'scan', params: first }
                : method === 'driver.invoke'
                  ? { method: 'invoke', params: { method: first, args: second } }
                  : undefined;
    if (!call) throw Error('FORBIDDEN');
    return driver(authorizeCall(session, call));
}

// Resolve the projection only after the caller has authorized the exact
// connection, model revision and field set. Never forward arbitrary guest data.
export async function readRerankDocuments(session: AppSession, input: AiRerank, driver: (call: DriverCall) => Promise<unknown>): Promise<string[]> {
    if (session.manifest.type !== 'datasource' || !session.manifest.driver.methods.includes('readRerankFields')) throw Error('FORBIDDEN');
    const parsed = aiRerankSchema.safeParse(input);
    if (!parsed.success) throw Error('INVALID_REQUEST');
    const { table, version, rowIds, fields } = parsed.data;
    const result = await driver(authorizeCall(session, { method: 'invoke', params: { method: 'readRerankFields', args: { table, version, rowIds, fields } } }));
    if (!Array.isArray(result) || result.length !== rowIds.length) throw Error('INVALID_OUTPUT');
    let total = 0;
    return Array.from(result, value => {
        if (typeof value !== 'string' || !value.trim()) throw Error('RERANK_TEXT_MISSING');
        const bytes = Buffer.byteLength(value);
        total += bytes;
        if (bytes > 4096 || total > 512 * 1024) throw Error('MESSAGE_TOO_LARGE');
        return value;
    });
}
