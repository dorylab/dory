import { fileURLToPath } from 'node:url';
import { utilityProcess } from 'electron';
import { DriverRuntime as SharedDriverRuntime } from '@dory/app-host/runtime';

export class DriverRuntime extends SharedDriverRuntime {
    constructor(onClosed: (sessionId: string, reason: string) => void) {
        super(onClosed, (root, entry) =>
            utilityProcess.fork(fileURLToPath(new URL('./child.js', import.meta.url)), [entry], {
                cwd: root,
                env: { LANG: 'en_US.UTF-8' },
                stdio: 'ignore',
                serviceName: 'Dory App Driver',
            }),
        );
    }
}
