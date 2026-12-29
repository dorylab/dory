import type { RemoteConfig } from '@getdory/app-protocol';
import { defineDriver } from '@getdory/app-protocol/driver';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { orders, snapshot } from './orders.ts';

export const { hello, test, open } = defineDriver<RemoteConfig>({
    features: manifest.driver,
    async open({ remote, preview }, signal, network) {
        if (preview) return orders({ version: 1, januaryChange: 0, discount: false });
        const url = new URL(remote.endpoint);
        if (!network || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
            throw Error('INVALID_REQUEST');
        }
        url.pathname = url.pathname.replace(/\/?$/, '/snapshot');
        const response = await network.fetch(url.href, { signal });
        if (!response.ok) throw Error('DRIVER_ERROR');
        return orders(snapshot.parse(await response.json()));
    },
});
