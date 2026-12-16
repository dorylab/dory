import { connect, type Socket } from 'node:net';
import type { AppSession, BackendCall, BackendEvent } from '@getdory/app-protocol';

type Request = { session: AppSession; userId: string; organizationId: string; activation: string; call: BackendCall };
type Callbacks = {
    signal: AbortSignal;
    check: () => Promise<void>;
    operation: (method: string, args: unknown[]) => Promise<unknown>;
    event: (event: BackendEvent) => Promise<void>;
};
export type BackendTunnel = (request: Request, handlers: Callbacks) => Promise<unknown>;
const encode = (data: unknown) => JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? String(v) : v)) + '\n';
function frames(socket: Socket) {
    const reader = socket[Symbol.asyncIterator]();
    let buffer = '';
    socket.setEncoding('utf8');
    socket.setTimeout(35000, () => socket.destroy());
    return async function read() {
        while (!buffer.includes('\n')) {
            const { value, done } = await reader.next();
            if (done) throw Error('SESSION_CLOSED');
            buffer += value;
            if (buffer.length > 6 * 1024 * 1024) throw Error('MESSAGE_TOO_LARGE');
        }
        const cut = buffer.indexOf('\n');
        const frame = JSON.parse(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 1);
        return frame;
    };
}

// One private, authenticated, bounded duplex connection per invocation.
// One outstanding callback gives pull-based backpressure all the way to the guest.
export function tunnel(path: string, token: string): BackendTunnel {
    return async (request, { signal, check, operation, event }) => {
        signal.throwIfAborted();
        const socket = connect(path);
        const abort = () => socket.destroy();
        signal.addEventListener('abort', abort, { once: true });
        const read = frames(socket);
        let stream: AsyncIterator<string> | undefined;
        try {
            socket.write(encode({ token, request }));
            for (;;) {
                const frame = await read();
                if (frame.error) throw Error(frame.error);
                await check();
                signal.throwIfAborted();
                if (frame.type === 'done') return frame.value;
                let value: unknown;
                if (frame.type === 'event') await event(frame.event);
                else if (frame.type === 'operation') {
                    if (frame.method === '$next') value = await stream?.next();
                    else {
                        const result = await operation(frame.method, frame.args);
                        if (frame.method === 'http.stream') {
                            stream = (result as AsyncIterable<string>)[Symbol.asyncIterator]();
                            value = await stream.next();
                        } else value = result;
                    }
                } else throw Error('INVALID_REQUEST');
                signal.throwIfAborted();
                socket.write(encode({ value }));
            }
        } finally {
            signal.removeEventListener('abort', abort);
            socket.destroy();
            void stream?.return?.().catch(() => {});
        }
    };
}

export async function receiveBackend(socket: Socket, token: string, run: BackendTunnel) {
    const controller = new AbortController();
    socket.once('close', () => controller.abort());
    socket.once('end', () => controller.abort());
    socket.on('error', () => controller.abort());
    const read = frames(socket);
    const ask = async (data: object) => {
        controller.signal.throwIfAborted();
        socket.write(encode(data));
        return (await read()).value;
    };
    try {
        const frame = await read();
        if (frame.token !== token) throw Error('FORBIDDEN');
        const value = await run(frame.request, {
            signal: controller.signal,
            check: async () => controller.signal.throwIfAborted(),
            event: event => ask({ type: 'event', event }),
            operation: async (method, args) => {
                const value = await ask({ type: 'operation', method, args });
                if (method !== 'http.stream') return value;
                return (async function* () {
                    for (let packet = value; !packet.done; packet = await ask({ type: 'operation', method: '$next' })) yield packet.value;
                })();
            },
        });
        socket.end(encode({ type: 'done', value }));
    } catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (!socket.destroyed) socket.end(encode({ error: /^[A-Z_]{2,64}$/.test(code) ? code : 'BACKEND_EXECUTION' }));
    }
}
