import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isUtf8 } from 'node:buffer';
import { launch } from '../../transport/worker.mjs';
import { requireOk } from '../../limits.mjs';

let spawnWorker = () =>
    fork(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [], {
        env: { LANG: 'en_US.UTF-8' },
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
export function configureWorker(spawn) {
    spawnWorker = spawn;
}

function decode(artifact) {
    const bytes = artifact.files.get(artifact.entry);
    requireOk(artifact.entry === 'backend/index.js' && artifact.files.size === 1 && isUtf8(bytes), 'INVALID_BACKEND');
    return { code: Buffer.from(bytes).toString('utf8'), methods: Object.keys(artifact.contract.methods) };
}

export const quickjs = {
    id: 'javascript',
    abiVersion: 1,
    async probe(artifact, signal) {
        const ready = await launch(
            spawnWorker,
            { ...decode(artifact), timeout: 8000 },
            () => {
                throw Error('FORBIDDEN');
            },
            signal,
        );
        requireOk(ready === true, 'INVALID_BACKEND');
    },
    async *execute({ artifact, metadata, call, timeout, measure }, host, signal) {
        const payload = { ...decode(artifact), metadata, call, timeout, measure: !!measure };
        // One outstanding worker request at a time. The worker cannot emit
        // another chunk until the gateway acknowledges the current one.
        let next = Promise.withResolvers();
        let pending;
        const dispatch = (method, args) => {
            if (method !== '$progress' && method !== '$chunk') return host.call(method, args);
            pending = Promise.withResolvers();
            next.resolve({ type: method.slice(1), value: args[0] });
            return pending.promise;
        };
        launch(spawnWorker, payload, dispatch, signal, measure).then(
            value => next.resolve({ type: 'result', value }),
            error => next.resolve({ type: 'error', code: error.message }),
        );
        try {
            for (;;) {
                const event = await next.promise;
                yield event;
                if (!pending) return;
                next = Promise.withResolvers();
                pending.resolve(null);
                pending = undefined;
            }
        } finally {
            pending?.reject(Error('CANCELLED'));
        }
    },
};
