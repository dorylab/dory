// Host-owned transport. No guest URL, custom headers, redirect handling,
// environment proxies or connection pooling are allowed on this path.
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { addAbortSignal } from 'node:stream';
import { checkServerIdentity, connect } from 'node:tls';
import type { IncomingMessage } from 'node:http';
import type { BackendManifest } from '@getdory/app-protocol';

type Service = NonNullable<BackendManifest['services']>[string];
type Operation = Service['operations'][string];
const local = new BlockList();
for (const [base, bits] of [
    ['10.0.0.0', 8],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
] as const)
    local.addSubnet(base, bits);
local.addSubnet('fc00::', 7, 'ipv6');
const unavailable = new BlockList();
for (const [base, bits] of [
    ['0.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['168.63.129.16', 32],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
] as const)
    unavailable.addSubnet(base, bits);
for (const [base, bits] of [
    ['2001::', 23],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['3fff::', 20],
    ['fd00:ec2::254', 128],
] as const)
    unavailable.addSubnet(base, bits, 'ipv6');
const mapped = new BlockList();
mapped.addSubnet('::ffff:0:0', 96, 'ipv6');
const global = new BlockList();
global.addSubnet('2000::', 3, 'ipv6');

export function addressScope(address: string) {
    const kind = isIP(address) === 4 ? 'ipv4' : 'ipv6';
    if ((kind === 'ipv6' && mapped.check(address, kind)) || !isIP(address) || address.includes('%') || unavailable.check(address, kind)) throw Error('FORBIDDEN');
    if (local.check(address, kind)) return 'private';
    if (kind === 'ipv6' && !global.check(address, kind)) throw Error('FORBIDDEN');
    return 'public';
}

export function serviceOrigin(value: string) {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw Error('INVALID_REQUEST');
    }
    if (url.protocol !== 'https:' || !url.hostname || url.port === '0' || (url.origin !== value && url.origin + '/' !== value)) throw Error('INVALID_REQUEST');
    return url.origin;
}

const hostname = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');
async function resolve(origin: string, signal: AbortSignal) {
    const name = hostname(new URL(serviceOrigin(origin)));
    signal.throwIfAborted();
    const records = isIP(name)
        ? [{ address: name }]
        : await new Promise<{ address: string }[]>((res, rej) => {
              const timer = setTimeout(() => rej(Error('SERVICE_UNAVAILABLE')), 5000);
              const abort = () => rej(Error('CANCELLED'));
              signal.addEventListener('abort', abort, { once: true });
              lookup(name, { all: true, verbatim: true })
                  .then(res, () => rej(Error('SERVICE_UNAVAILABLE')))
                  .finally(() => {
                      clearTimeout(timer);
                      signal.removeEventListener('abort', abort);
                  });
          });
    signal.throwIfAborted();
    if (!records.length || records.length > 64) throw Error('SERVICE_UNAVAILABLE');
    return records.map(({ address }) => ({ address, scope: addressScope(address) }));
}

export async function approveOrigin(origin: string, privateNetwork: boolean, signal: AbortSignal) {
    const records = await resolve(origin, signal);
    if (records.some(record => (record.scope === 'private') !== privateNetwork)) throw Error('FORBIDDEN');
    return privateNetwork ? records.map(x => x.address) : [];
}

// Private approval pins the exact IPs too. A rotation to a different private
// address, or a change between public and private, always needs reapproval.
export function selectAddress(records: { address: string }[], privateAddresses: string[]) {
    if (!records.length || records.some(({ address }) => (addressScope(address) === 'private' ? !privateAddresses.includes(address) : privateAddresses.length > 0)))
        throw Error('FORBIDDEN');
    return records[0].address;
}

// A service test verifies only DNS, TLS and the approved origin. It never
// sends an API key, user data, or a billable generation request.
export async function testServiceOrigin(origin: string, privateAddresses: string[], signal: AbortSignal) {
    const url = new URL(serviceOrigin(origin));
    const name = hostname(url);
    const address = selectAddress(await resolve(origin, signal), privateAddresses);
    await new Promise<void>((resolve, reject) => {
        const socket = connect({
            host: address,
            port: Number(url.port || 443),
            servername: isIP(name) ? undefined : name,
            rejectUnauthorized: true,
            checkServerIdentity: (_, cert) => checkServerIdentity(name, cert),
        });
        addAbortSignal(AbortSignal.any([signal, AbortSignal.timeout(8000)]), socket);
        socket.once('error', () => reject(Error('SERVICE_UNAVAILABLE')));
        socket.once('secureConnect', () => {
            if (socket.remoteAddress === address && socket.authorized) resolve();
            else reject(Error('SERVICE_UNAVAILABLE'));
            socket.destroy();
        });
    });
}

type Request = {
    origin: string;
    privateAddresses: string[];
    operation: Operation;
    body?: unknown;
    secret?: string;
    signal: AbortSignal;
    check: () => Promise<void>;
};
const byteLimit = 4 * 1024 * 1024;
async function send({ origin, privateAddresses, operation, body, secret, signal, check }: Request) {
    const url = new URL(serviceOrigin(origin));
    const name = hostname(url);
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if ((bytes?.length ?? 0) > 1024 * 1024) throw Error('MESSAGE_TOO_LARGE');
    if (operation.method === 'GET' && bytes) throw Error('INVALID_REQUEST');
    const address = selectAddress(await resolve(origin, signal), privateAddresses);
    await check();
    signal.throwIfAborted();
    return new Promise<IncomingMessage>((res, rej) => {
        const req = request(
            {
                hostname: address,
                port: url.port || 443,
                servername: isIP(name) ? '' : name,
                agent: false,
                rejectUnauthorized: true,
                checkServerIdentity: (_, cert) => checkServerIdentity(name, cert),
                method: operation.method,
                path: operation.path,
                headers: {
                    Host: url.host,
                    Accept: operation.stream ? 'text/event-stream, application/json' : 'application/json',
                    ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
                    ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
                },
                signal,
            },
            response => {
                if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300 || response.headers['content-encoding']) {
                    response.destroy();
                    rej(Error('SERVICE_UNAVAILABLE'));
                } else res(response);
            },
        );
        req.on('error', () => rej(Error('SERVICE_UNAVAILABLE')));
        req.once('socket', socket => {
            socket.once('secureConnect', () => {
                if (socket.remoteAddress !== address) {
                    req.destroy(Error('FORBIDDEN'));
                    return;
                }
                void check().then(
                    () => {
                        if (signal.aborted) req.destroy();
                        else req.end(bytes);
                    },
                    () => req.destroy(Error('FORBIDDEN')),
                );
            });
        });
    });
}

// Keep a small suffix until the next packet arrives to suppress reflected
// bearer tokens even when split across several transport chunks.
export async function* serviceStream(input: Request): AsyncGenerator<string> {
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(input.operation.stream ? 120000 : 30000)]);
    const response = await send({ ...input, signal });
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const keep = (input.secret?.length ?? 1) - 1;
    let length = 0,
        remainder = '';
    try {
        for await (const data of response) {
            length += data.length;
            if (length > byteLimit) throw Error('MESSAGE_TOO_LARGE');
            remainder += decoder.decode(data, { stream: true });
            if (input.secret && remainder.includes(input.secret)) throw Error('FORBIDDEN');
            while (remainder.length > keep) {
                await input.check();
                signal.throwIfAborted();
                const end = Math.min(8192, remainder.length - keep);
                yield remainder.slice(0, end);
                remainder = remainder.slice(end);
            }
        }
        remainder += decoder.decode();
        if (remainder) {
            await input.check();
            signal.throwIfAborted();
            yield remainder;
        }
    } finally {
        response.destroy();
    }
}

export async function serviceJson(input: Request): Promise<unknown> {
    let result = '';
    for await (const chunk of serviceStream(input)) result += chunk;
    try {
        const parsed: unknown = result ? JSON.parse(result) : null;
        if (input.secret && JSON.stringify(parsed).includes(input.secret)) throw Error();
        return parsed;
    } catch {
        throw Error('SERVICE_UNAVAILABLE');
    }
}
