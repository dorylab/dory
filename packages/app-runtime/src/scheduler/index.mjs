import { requireOk } from '../limits.mjs';
const active = new Map();
const queue = [];
let running = 0;
function schedule() {
    while (queue.length && running < 12) {
        const index = queue.findIndex(job => (active.get(job.key) ?? 0) < 4);
        if (index < 0) return;
        const [job] = queue.splice(index, 1);
        running++;
        active.set(job.key, (active.get(job.key) ?? 0) + 1);
        job.start();
    }
}
export function acquire(key, signal) {
    requireOk(queue.length < 64, 'APP_BUSY');
    return new Promise((resolve, reject) => {
        const cancel = () => {
            const i = queue.indexOf(job);
            if (i >= 0) queue.splice(i, 1);
            reject(Error('CANCELLED'));
        };
        const job = {
            key,
            start() {
                signal.removeEventListener('abort', cancel);
                resolve(() => {
                    running--;
                    const count = active.get(key) - 1;
                    if (count === 0) active.delete(key);
                    else active.set(key, count);
                    schedule();
                });
            },
        };
        if (signal.aborted) return cancel();
        signal.addEventListener('abort', cancel, { once: true });
        queue.push(job);
        schedule();
    });
}
