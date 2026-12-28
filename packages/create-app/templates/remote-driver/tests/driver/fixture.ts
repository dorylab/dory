import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { item } from '../../driver/src/items.ts';

export async function setup(t: TestContext) {
    const rows = [
        { id: 'apple', name: 'Apple' },
        { id: 'pear', name: 'Pear' },
    ];
    const server = createServer(async (request, response) => {
        if (request.url !== '/v1/items') return response.writeHead(404).end();
        if (request.method === 'GET') return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows));
        if (request.method !== 'POST') return response.writeHead(405).end();
        let body = '';
        for await (const chunk of request) body += chunk;
        const row = item.parse(JSON.parse(body));
        if (rows.some(({ id }) => id === row.id)) return response.writeHead(409).end();
        rows.push(row);
        response.writeHead(201).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server[Symbol.asyncDispose]());
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No test endpoint');
    const endpoint = 'http://127.0.0.1:' + address.port + '/v1';
    return { config: { remote: { endpoint } }, network: { fetch } };
}
