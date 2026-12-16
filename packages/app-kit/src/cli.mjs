#!/usr/bin/env node
import { fork } from 'node:child_process';
import { run } from './command.mjs';

if (!process.argv.slice(2).includes('--json')) {
    await run();
} else {
    // Vite loads user configuration and can run plugins that write directly to
    // stdout. Keep diagnostics, npm scripts and driver output off the event stream.
    const worker = fork(new URL('./command.mjs', import.meta.url), process.argv.slice(2), {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv: [],
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => worker.kill(signal));
    worker.on('message', event => process.stdout.write(JSON.stringify(event) + '\n'));
    worker.once('close', code => {
        process.exitCode = code ?? 1;
    });
}
