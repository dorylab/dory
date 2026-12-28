import type { RemoteConfig } from '@getdory/app-protocol';
import { defineDriver } from '@getdory/app-protocol/driver';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { item, items } from './items.ts';

export const { hello, test, open } = defineDriver<RemoteConfig>({
    features: manifest.driver,
    async open({ remote, preview }, signal, network) {
        if (preview) {
            // CLI preview has no credentials and never connects to a real server.
            const rows = [
                { id: 'apple', name: 'Apple' },
                { id: 'pear', name: 'Pear' },
            ];
            return items({
                async read() {
                    return rows;
                },
                async insert(row) {
                    if (rows.some(({ id }) => id === row.id)) throw Error('DUPLICATE_ID');
                    rows.push(row);
                },
                close() {
                    rows.length = 0;
                },
            });
        }

        const url = new URL(remote.endpoint);
        if (!network || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw Error('INVALID_REQUEST');
        }
        url.pathname = url.pathname.replace(/\/?$/, '/items');
        const endpoint = url.href;
        // httpEndpoint gives this connection a host-managed transport, including TLS and SSH settings.
        const read = async (signal: AbortSignal) => {
            const response = await network.fetch(endpoint, { signal });
            if (!response.ok) throw Error('DRIVER_ERROR');
            return item.array().parse(await response.json());
        };
        await read(signal);
        return items({
            read,
            async insert(row, signal) {
                const response = await network.fetch(endpoint, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(row),
                    signal,
                });
                if (response.status !== 201) throw Error(response.status === 409 ? 'DUPLICATE_ID' : 'DRIVER_ERROR');
            },
            close() {},
        });
    },
});
