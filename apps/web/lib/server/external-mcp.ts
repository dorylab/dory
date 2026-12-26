import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const blocked = new BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8],
    ['9.0.0.0', 8],
    ['10.0.0.0', 8],
    ['11.0.0.0', 8],
    ['21.0.0.0', 8],
    ['30.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['168.63.129.16', 32],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
] as const)
    blocked.addSubnet(address, prefix);
for (const [address, prefix] of [
    ['2001::', 23],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['3fff::', 20],
] as const)
    blocked.addSubnet(address, prefix, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicMcpAddress(address: string) {
    const family = isIP(address);
    return family === 4 ? !blocked.check(address) : family === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export function normalizeMcpEndpoint(input: string): string | null {
    const raw = input.trim();
    if (!raw.startsWith('https://') || /[?\\#\s\x00-\x1f\x7f]/.test(raw)) return null;
    try {
        const url = new URL(raw);
        if (!url.hostname.includes('.') || url.hostname.endsWith('.') || isIP(url.hostname) || url.username || url.password || url.port) return null;
        return url.href;
    } catch {
        return null;
    }
}

export function externalMcpAllowed(endpoint: string) {
    return Boolean(normalizeMcpEndpoint(endpoint) && process.env.DORY_EXTERNAL_MCP_ENDPOINTS?.split(',').some(value => normalizeMcpEndpoint(value) === endpoint));
}

const MAX_BYTES = 512 * 1024;
const MAX_HTTP_REQUESTS = 8;

export function metadataTransport(endpoint: string, address: string, deadline: AbortSignal): NonNullable<ConstructorParameters<typeof StreamableHTTPClientTransport>[1]>['fetch'] {
    const target = new URL(endpoint);
    let count = 0;
    return async (input, init) => {
        if (String(input) !== target.href || ++count > MAX_HTTP_REQUESTS || !isPublicMcpAddress(address)) throw new Error('MCP request denied');
        const method = init?.method ?? 'GET';
        if (!['POST', 'GET', 'DELETE'].includes(method)) throw new Error('Unsupported MCP method');
        const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
        const body = init?.body;
        if (body != null) {
            if (method !== 'POST' || typeof body !== 'string' || Buffer.byteLength(body) > 16 * 1024) throw new Error('Invalid MCP request');
            const message: unknown = JSON.parse(body);
            if (
                !message ||
                typeof message !== 'object' ||
                !('method' in message) ||
                !['initialize', 'notifications/initialized', 'tools/list', 'notifications/cancelled'].includes(String(message.method))
            ) {
                throw new Error('Only MCP metadata requests are permitted');
            }
        } else if (method === 'POST') throw new Error('Invalid MCP request');
        const sdkHeaders = new Headers(init?.headers);
        const headers: Record<string, string> = { host: target.host, 'accept-encoding': 'identity' };
        for (const key of ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version']) {
            const value = sdkHeaders.get(key);
            if (value && value.length <= 1024) headers[key] = value;
        }
        if (body) headers['content-length'] = String(Buffer.byteLength(body));
        return new Promise<Response>((resolve, reject) => {
            const req = request(
                { hostname: address, servername: target.hostname, port: 443, path: target.pathname, method, headers, signal, agent: false, rejectUnauthorized: true },
                res => {
                    const status = res.statusCode ?? 500;
                    if ((status >= 300 && status < 400) || res.headers['content-encoding'] || Number(res.headers['content-length']) > MAX_BYTES) {
                        res.destroy();
                        reject(new Error('Unexpected MCP response'));
                        return;
                    }
                    const responseHeaders = new Headers();
                    for (const key of ['content-type', 'mcp-session-id']) {
                        const value = res.headers[key];
                        if (typeof value === 'string' && value.length <= 1024) responseHeaders.set(key, value);
                    }
                    if (status === 204 || status === 205 || status < 200 || status >= 300) {
                        res.destroy();
                        resolve(new Response(null, { status: status < 200 ? 502 : status, headers: responseHeaders }));
                        return;
                    }
                    async function* capped() {
                        let size = 0;
                        for await (const chunk of res) {
                            size += chunk.length;
                            if (size > MAX_BYTES) throw new Error('MCP response is too large');
                            yield chunk;
                        }
                    }
                    resolve(new Response(Readable.toWeb(Readable.from(capped())) as ReadableStream<Uint8Array>, { status, headers: responseHeaders }));
                },
            );
            req.on('error', reject);
            req.end(body ?? undefined);
        });
    };
}

export async function inspectExternalMcp(endpoint: string, requestSignal: AbortSignal) {
    if (!externalMcpAllowed(endpoint)) throw new Error('MCP endpoint is not approved');
    const lifetime = new AbortController();
    const expires = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([requestSignal, expires, lifetime.signal]);
    const records = await new Promise<Awaited<ReturnType<typeof lookupAll>>>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.throwIfAborted();
        signal.addEventListener('abort', abort, { once: true });
        void lookupAll(new URL(endpoint).hostname)
            .then(resolve, reject)
            .finally(() => signal.removeEventListener('abort', abort));
    });
    if (!records.length || records.length > 32 || records.some(record => !isPublicMcpAddress(record.address))) throw new Error('MCP host is not public');
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
        fetch: metadataTransport(endpoint, (records.find(record => record.family === 4) ?? records[0]).address, signal),
        reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 100, maxReconnectionDelay: 100, reconnectionDelayGrowFactor: 1 },
    });
    const client = new Client({ name: 'Dory MCP Inspector', version: '1.0.0' });
    const options = { signal, timeout: 8_000 };
    try {
        await client.connect(transport, options);
        if (!client.getServerCapabilities()?.tools) return { tools: [], truncated: false };
        const { tools, nextCursor } = await client.listTools(undefined, options);
        return {
            tools: tools.slice(0, 50).map(tool => ({ name: tool.name.slice(0, 120), description: tool.description?.slice(0, 400) ?? '' })),
            truncated: Boolean(nextCursor) || tools.length > 50,
        };
    } finally {
        try {
            if (transport.sessionId && !signal.aborted) await transport.terminateSession().catch(() => undefined);
        } finally {
            lifetime.abort();
            await client.close();
        }
    }
}

const lookupAll = (name: string) => lookup(name, { all: true });
