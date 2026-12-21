import { connect as connectTcp } from 'node:net';
import { createSecureContext } from 'node:tls';
import { createSshTunnel, type SshTunnel } from '@dory/drivers/core/ssh';
import { buildSecureContextOptions } from '@dory/drivers/core/tls';
import { remoteNetworkSchema, type DriverNetwork } from '@getdory/app-protocol';
import { Agent, buildConnector } from 'undici';

type Transport = DriverNetwork & { close: () => Promise<void> };

export async function openNetwork(endpoint: unknown, input: unknown, signal: AbortSignal): Promise<Transport> {
    let url: URL;
    try {
        if (typeof endpoint !== 'string') throw Error();
        url = new URL(endpoint);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error();
    } catch {
        throw Error('INVALID_REQUEST');
    }
    const parsed = remoteNetworkSchema.safeParse(input ?? {});
    if (!parsed.success) throw Error('INVALID_REQUEST');
    const { ssh, tls } = parsed.data;
    if (tls && url.protocol !== 'https:') throw Error('TLS_FAILED');

    const timeout = 10_000;
    let tunnel: SshTunnel | undefined;
    let secureContext;
    try {
        if (tls) secureContext = createSecureContext(buildSecureContextOptions(tls));
    } catch {
        throw Error('TLS_FAILED');
    }

    try {
        if (ssh) {
            const hostname = url.hostname.replace(/^\[|\]$/g, '');
            const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
            tunnel = await createSshTunnel(hostname, port, { ...ssh, enabled: true }, { signal });
        }
        signal.throwIfAborted();
    } catch (error) {
        await tunnel?.close();
        signal.throwIfAborted();
        if ((error as Error)?.message === 'AUTH_FAILED' || (error as { level?: string })?.level === 'client-authentication') throw Error('AUTH_FAILED');
        throw Error('NETWORK_UNREACHABLE');
    }

    const connector = buildConnector({ secureContext, timeout });
    const destination = tunnel;
    const agent =
        tunnel || tls
            ? new Agent({
                  connections: 4,
                  connect: destination
                      ? (options, callback) => {
                            if (url.protocol === 'http:') {
                                connector({ ...options, hostname: destination.localHost, port: String(destination.localPort) }, callback);
                                return;
                            }
                            const socket = connectTcp(destination.localPort, destination.localHost);
                            const fail = (error: Error) => {
                                callback(error, null);
                                socket.destroy();
                            };
                            socket.once('error', fail);
                            socket.setTimeout(timeout, () => socket.destroy(Error('NETWORK_UNREACHABLE')));
                            socket.once('connect', () => {
                                socket.setTimeout(0);
                                socket.removeListener('error', fail);
                                try {
                                    // TLS validates the database hostname over the forwarded socket.
                                    connector({ ...options, httpSocket: socket }, callback);
                                } catch (error) {
                                    fail(error instanceof Error ? error : Error('TLS_FAILED'));
                                }
                            });
                        }
                      : connector,
              })
            : undefined;

    return {
        async fetch(input, options) {
            const target = new URL(input);
            if (target.origin !== url.origin || target.username || target.password) throw Error('INVALID_REQUEST');
            const headers = new Headers(options?.headers);
            headers.delete('host');
            try {
                const init = { ...options, headers, redirect: 'error' as const, dispatcher: agent };
                return await fetch(target, init);
            } catch (error) {
                options?.signal?.throwIfAborted();
                const cause = error instanceof Error && 'cause' in error ? (error.cause ?? error) : error;
                const code = (cause as { code?: string } | undefined)?.code ?? '';
                if (/^(ERR_(TLS|SSL)_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/.test(code)) throw Error('TLS_FAILED');
                throw error;
            }
        },
        async close() {
            try {
                await agent?.destroy();
            } finally {
                await tunnel?.close();
            }
        },
    };
}
