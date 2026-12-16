import { authorizeCall, connectionCall, type AppSession, type DriverCall, type ConnectionCall } from '@getdory/app-protocol';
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
            ? { method: 'listTables', params: {} }
            : method === 'catalog.describeTable'
              ? { method: 'describeTable', params: { table: first } }
              : method === 'data.scan'
                ? { method: 'scan', params: first }
                : method === 'driver.invoke'
                  ? { method: 'invoke', params: { method: first, args: second } }
                  : undefined;
    if (!call) throw Error('FORBIDDEN');
    return driver(authorizeCall(session, call));
}
