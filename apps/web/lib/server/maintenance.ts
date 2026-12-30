// Instrumentation and request handlers can live in separate Next.js bundles.
type Worker = 'knowledge' | 'imports' | 'reports' | 'shareRevocations' | 'shareExpiry' | 'uploads';
type Maintenance = { refresh: () => void; stop: () => void };
const state = globalThis as typeof globalThis & { doryMaintenance?: Partial<Record<Worker, Maintenance>> };
const workers = (state.doryMaintenance ??= {});

export function refreshMaintenance(name: Worker) {
    workers[name]?.refresh();
}

export function stopMaintenance(name: Worker) {
    workers[name]?.stop();
    delete workers[name];
}

export function startMaintenance(name: Worker, next: () => Promise<number | null>, run: () => Promise<void>) {
    if (workers[name]) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let busy = false;
    let dirty = false;
    let retryAfter = 0;
    let retryDelay = 60_000;

    function schedule(deadline: number) {
        // Artifact retention can exceed Node's maximum timeout. Re-arm locally until due.
        const delay = deadline - Date.now();
        timer = setTimeout(
            () => {
                if (Date.now() < deadline) schedule(deadline);
                else void update(true);
            },
            Math.min(2_147_483_647, Math.max(0, delay)),
        );
        timer.unref?.();
    }

    async function update(due: boolean) {
        if (stopped) return;
        if (busy) {
            dirty = true;
            return;
        }
        busy = true;
        clearTimeout(timer);
        try {
            if (due) {
                await run();
                retryAfter = Date.now() + 15_000;
            }
            let deadline: number | null;
            do {
                dirty = false;
                deadline = await next();
            } while (dirty && !stopped);
            retryDelay = 60_000;
            // A due job may still be waiting for an active worker to free a slot.
            if (!stopped && deadline !== null) schedule(Math.max(deadline, retryAfter));
        } catch {
            console.error('[' + name + '] Maintenance failed, retrying in ' + retryDelay / 1000 + ' seconds.');
            if (!stopped) schedule(Date.now() + retryDelay);
            retryDelay = Math.min(retryDelay * 2, 3600_000);
        } finally {
            busy = false;
        }
    }

    workers[name] = {
        refresh: () => void update(false),
        stop: () => {
            stopped = true;
            clearTimeout(timer);
        },
    };
    workers[name].refresh();
}
