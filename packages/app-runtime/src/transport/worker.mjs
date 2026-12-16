import { requireOk } from '../limits.mjs';
export function launch(spawnWorker, payload, dispatch, signal, measure) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const worker = spawnWorker();
        let settled = false;
        let idle;
        function finish(error, value) {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', abort);
            clearTimeout(idle);
            try {
                worker.kill('SIGKILL');
            } catch {}
            if (error) reject(error);
            else resolve(value);
        }
        const abort = () => finish(Error(signal.reason?.name === 'TimeoutError' ? 'BACKEND_TIMEOUT' : 'CANCELLED'));
        const arm = () => {
            clearTimeout(idle);
            idle = setTimeout(() => finish(Error('BACKEND_TIMEOUT')), 30000);
        };
        signal.addEventListener('abort', abort, { once: true });
        worker.once('exit', () => finish(Error('BACKEND_CRASHED')));
        worker.once('error', () => finish(Error('BACKEND_CRASHED')));
        const send = message => (worker.postMessage ? worker.postMessage(message) : worker.send(message));
        worker.on('message', async message => {
            if (settled) return;
            try {
                if (message.type === 'done') {
                    if (Number.isSafeInteger(message.memory)) measure?.(message.memory);
                    return finish(null, message.value);
                }
                if (message.type === 'failed') return finish(Error(message.code));
                requireOk(message.type === 'request', 'INVALID_REQUEST');
                arm();
                const value = await dispatch(message.method, message.args);
                if (!settled) send({ value });
            } catch (error) {
                finish(error);
            }
        });
        arm();
        try {
            send(payload);
        } catch (error) {
            finish(error);
        }
    });
}
