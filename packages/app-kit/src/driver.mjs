import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DRIVER_PROTOCOL_VERSION, MAX_MESSAGE, REMOTE_SQL_TIMEOUT_MS } from '@getdory/app-protocol';

export function sampleDirectory(root) {
    return resolve(root, 'fixtures/data');
}

// Development drivers run with the developer's OS privileges. Pass only the
// CLI-selected directory and never accept a path from a driver RPC.
export function launchDriver(root, driver, directory, onCrash = () => {}, remoteConfig, development) {
    const sessionId = randomUUID();
    const pending = new Map();
    const source = resolve(root, 'driver/src/index.ts');
    const entry = existsSync(source) ? source : resolve(root, driver.entry);
    const child = fork(new URL('driver-child.mjs', import.meta.url), [entry, directory, ...(remoteConfig ? [resolve(root, remoteConfig)] : [])], {
        cwd: root,
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    });
    let closed = false;
    function close(crash = false) {
        if (closed) return;
        closed = true;
        if (child.connected) child.disconnect();
        for (const done of pending.values()) done({ error: 'DRIVER_UNAVAILABLE' });
        if (child.exitCode === null) setTimeout(() => child.kill('SIGKILL'), 1500).unref();
        if (crash) onCrash();
    }
    child.on('error', () => close(true));
    child.on('exit', () => close(true));
    child.on('message', message => {
        if (closed || message.protocolVersion !== DRIVER_PROTOCOL_VERSION || message.sessionId !== sessionId) return;
        if (development && (message.mode === 'sample' || message.mode === 'live')) development.mode = message.mode;
        pending.get(message.requestId)?.(message);
    });
    function request(method, params = {}, requestId = randomUUID(), context) {
        return new Promise((resolve, reject) => {
            if (closed || !child.connected) throw Error('DRIVER_UNAVAILABLE');
            if (pending.size >= 32 || pending.has(requestId)) throw Error('APP_BUSY');
            const message = { requestId, sessionId, protocolVersion: DRIVER_PROTOCOL_VERSION, method, params, driver };
            if (method === 'open' && development) message.development = development;
            if (method === 'invoke' && development && context) message.context = context;
            if (Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE) throw Error('REQUEST_TOO_LARGE');
            const timer = setTimeout(
                () => {
                    if (method === 'executeSql') {
                        done({ error: params.readOnly ? 'DRIVER_TIMEOUT' : 'SQL_OUTCOME_UNKNOWN' });
                        void request('cancel', { requestId }).catch(() => {});
                    } else {
                        done({ error: 'DRIVER_TIMEOUT' });
                        close(true);
                    }
                },
                method === 'executeSql' ? REMOTE_SQL_TIMEOUT_MS : 30_000,
            );
            function done({ result, error }) {
                clearTimeout(timer);
                pending.delete(requestId);
                if (error) reject(Error(error));
                else resolve(result);
            }
            pending.set(requestId, done);
            child.send(message, error => {
                if (error) done({ error: 'DRIVER_UNAVAILABLE' });
            });
        });
    }
    return { request, close };
}
