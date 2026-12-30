import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';

export async function setup(t: Pick<TestContext, 'after'>) {
    const state = { version: 1, januaryChange: 0, discount: false };
    const server = createServer((request, response) => {
        if (request.url !== '/snapshot' || request.method !== 'GET') return response.writeHead(404).end();
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const disconnect = async () => {
        if (server.listening) await server[Symbol.asyncDispose]();
    };
    t.after(disconnect);
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No test endpoint');
    const endpoint = 'http://127.0.0.1:' + address.port;
    return {
        config: { remote: { endpoint } },
        network: { fetch },
        disconnect,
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
