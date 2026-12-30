import { pluginCall, pluginInfo, runPluginCall } from '@dory/app-host/work-agent';
import { manifestSchema, type RemoteConfig } from '@getdory/app-protocol';
import { defineDriver } from '@getdory/app-protocol/driver';
import features from '../../../create-app/templates/orders-example.json' with { type: 'json' };
import { orders } from '../../../create-app/templates/orders-example/driver/src/orders.ts';

export function createWorkDriver(id = 'orders', advanced = true) {
    const state = { version: 1, januaryChange: 0, discount: false };
    const reads = advanced ? features.reads : [];
    const manifest = manifestSchema.parse({
        schemaVersion: 2,
        apiVersion: 2,
        minHostVersion: '0.44.0',
        id: 'local.' + id,
        name: 'Orders',
        version: '0.1.0',
        publisher: 'local',
        type: 'datasource',
        driver: {
            id,
            name: 'Orders',
            entry: 'driver/index.cjs',
            fields: [{ key: 'endpoint', kind: 'text', label: 'Endpoint', required: true }],
            capabilities: features.capabilities,
            reads,
            methods: reads.map(read => read.method),
        },
        ui: { root: 'frontend/out', entry: '/' },
        workspace: { mode: 'composed', defaultView: 'explorer', views: [{ id: 'explorer', builtin: 'dory.explorer' }] },
    });
    if (manifest.type !== 'datasource') throw Error('Invalid sample');
    const connection = { id: 'app_' + id, appId: manifest.id, name: manifest.name, driverId: id, configVersion: 1 };
    const driver = defineDriver<RemoteConfig>({ features: manifest.driver, open: () => orders({ ...state }) });
    const info = pluginInfo(connection, manifest, false);
    async function read(method: string, args = '{}') {
        const signal = new AbortController().signal;
        const db = await driver.open({ remote: { endpoint: 'http://127.0.0.1' } }, signal);
        try {
            const result = await runPluginCall(
                { operation: 'read', connectionId: connection.id, call: pluginCall(method, args) },
                connection,
                manifest,
                await db.capabilities(),
                false,
                async call => {
                    switch (call.method) {
                        case 'invoke':
                            return db.invoke!(call.params, signal);
                        case 'scan':
                            return db.scan!(call.params, signal);
                        case 'query':
                            return db.query!(call.params, signal);
                        case 'listTables':
                            return db.listTables!(call.params, signal);
                        case 'describeTable':
                            return db.describeTable!(call.params, signal);
                        default:
                            throw Error('Unexpected method');
                    }
                },
            );
            if (!('data' in result || 'truncated' in result)) throw Error('Unexpected response');
            return { connectionId: connection.id, ...result };
        } finally {
            await db.close();
        }
    }
    return {
        manifest,
        connection,
        driver,
        info,
        read,
        changeJanuary() {
            state.januaryChange = 20;
            state.version++;
        },
        addDiscount() {
            state.discount = true;
            state.version++;
        },
    };
}
