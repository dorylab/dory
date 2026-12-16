import type { BackendEvent } from '@getdory/app-protocol';

import type { RequestOptions } from './index.js';

// A structural view of the contract keeps validators and handler code out of the page.
type Schema = { readonly _output: unknown };
export type AppContract = Record<string, { input: Schema; output: Schema; progress?: Schema; chunk?: Schema }>;
type Method<C extends AppContract, Streaming extends boolean> = string extends keyof C
    ? string
    : { [M in keyof C]: (C[M] extends { chunk: Schema } ? true : false) extends Streaming ? M : never }[keyof C] & string;
type Progress<P> = P extends { progress: Schema } ? P['progress']['_output'] : number;
export type StreamEvent<P extends AppContract[string]> =
    | { type: 'progress'; seq: number; value: Progress<P> }
    | { type: 'chunk'; seq: number; value: P extends { chunk: Schema } ? P['chunk']['_output'] : unknown }
    | { type: 'result'; seq: number; value: P['output']['_output'] };
export interface BackendClient<C extends AppContract> {
    invoke<M extends Method<C, false>>(
        method: M,
        input: C[M]['input']['_output'],
        options?: RequestOptions & { onProgress?: (value: Progress<C[M]>) => void | Promise<void> },
    ): Promise<C[M]['output']['_output']>;
    stream<M extends Method<C, true>>(method: M, input: C[M]['input']['_output'], options?: RequestOptions): AsyncIterable<StreamEvent<C[M]>>;
}
export type Reply = { id: string; result?: unknown; error?: string; event?: BackendEvent };

function channel() {
    let send!: (value: Reply) => void;
    const next = new Promise<Reply>(resolve => {
        send = resolve;
    });
    return { send, next };
}

export function backendClient<C extends AppContract>(port: MessagePort, pending: Map<string, (reply: Reply) => void>, nextId: () => string): BackendClient<C> {
    async function* read(method: string, input: unknown, stream: boolean, { signal, timeoutMs = stream ? 120000 : 30000 }: RequestOptions = {}) {
        signal?.throwIfAborted();
        const id = nextId();
        let slot = channel();
        let seq = 0;
        let waiting = true;
        let failed: Error | undefined;
        let complete = false;
        const abort = () => cancel(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        const timer = setTimeout(() => cancel(new DOMException('The Dory host did not respond in time.', 'TimeoutError')), timeoutMs);
        function cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            pending.delete(id);
        }
        function cancel(error: Error) {
            if (complete || failed) return;
            failed = error;
            cleanup();
            port.postMessage({ type: 'cancel', id });
            slot.send({ id });
        }
        try {
            pending.set(id, reply => {
                if (reply.error !== undefined) {
                    failed = new Error(reply.error);
                    cleanup();
                    slot.send(reply);
                    return;
                }
                if (!waiting) return cancel(new Error('INVALID_BACKEND_SEQUENCE'));
                waiting = false;
                slot.send(reply);
            });
            signal?.addEventListener('abort', abort, { once: true });
            port.postMessage({ id, method: 'backend', params: { method, input, stream } });
            for (;;) {
                const { event, result } = await slot.next;
                if (failed) throw failed;
                if (!event) {
                    complete = true;
                    cleanup();
                    yield { type: 'result' as const, seq, value: result };
                    return;
                }
                if (event.seq !== seq || (event.type !== 'progress' && (!stream || event.type !== 'chunk'))) throw new Error('INVALID_BACKEND_SEQUENCE');
                slot = channel();
                yield event;
                if (failed) throw failed;
                waiting = true;
                port.postMessage({ id, type: 'ack', seq: seq++ });
            }
        } finally {
            cancel(new DOMException('Aborted', 'AbortError'));
        }
    }

    return {
        async invoke(method, input, options) {
            for await (const event of read(method, input, false, options)) {
                if (event.type === 'result') return event.value;
                await options?.onProgress?.(event.value as Progress<C[typeof method]>);
            }
            throw new Error('BACKEND_CLOSED');
        },
        stream(method, input, options) {
            return read(method, input, true, options) as AsyncIterable<StreamEvent<C[typeof method]>>;
        },
    };
}
