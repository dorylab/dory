// A consumer acknowledges each event by completing onEvent. Never request the
// next frame while a downstream consumer is busy or after the session ends.
export async function executeRuntime(runtime, invocation, host, signal, onEvent) {
    const iterator = runtime.execute(invocation, host, signal)[Symbol.asyncIterator]();
    const cancelled = Promise.withResolvers();
    const abort = () => cancelled.reject(Error(signal.reason?.name === 'TimeoutError' ? 'BACKEND_TIMEOUT' : 'CANCELLED'));
    signal.addEventListener('abort', abort, { once: true });
    let timer;
    try {
        if (signal.aborted) throw Error('CANCELLED');
        for (;;) {
            timer = setTimeout(() => cancelled.reject(Error('BACKEND_TIMEOUT')), 30000);
            const { done, value: event } = await Promise.race([iterator.next(), cancelled.promise]);
            if (done || !event) throw Error('INVALID_OUTPUT');
            if (event.type === 'error') throw Error(event.code);
            if (event.type === 'result') return event.value;
            if (event.type !== 'chunk' && event.type !== 'progress') throw Error('INVALID_OUTPUT');
            await Promise.race([onEvent(event), cancelled.promise]);
            clearTimeout(timer);
            if (signal.aborted) throw Error('CANCELLED');
        }
    } finally {
        signal.removeEventListener('abort', abort);
        clearTimeout(timer);
        void Promise.resolve(iterator.return?.()).catch(() => {});
    }
}
