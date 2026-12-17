import type { ChildProcess } from 'node:child_process';
import { getBuiltinModule } from 'node:process';
import { join, resolve } from 'node:path';
import { connectHost, type AppHost } from '@dory/app-host/client';
import { isServerAppsEnabled } from '@dory/shared/runtime';

type HostState = { child?: ChildProcess; ready?: Promise<AppHost> };
// Next instrumentation and route modules can be compiled into separate bundles.
const globals = process as typeof process & { doryAppHost?: HostState };
const state = (globals.doryAppHost ??= {});

async function start(): Promise<AppHost> {
    const storage = resolve(/* turbopackIgnore: true */ process.env.DORY_APPS_STORAGE_DIR?.trim() || 'localdata/apps');
    // Run the separately bundled Node entry point without tracing it as a Next chunk.
    const { fork } = getBuiltinModule('child_process');
    const modulePath = join(/* turbopackIgnore: true */ process.cwd(), 'dist-scripts', 'app-host', 'host.mjs');
    const child = fork(modulePath, [storage], {
        env: {
            NODE_ENV: process.env.NODE_ENV,
            DORY_APP_OBJECT_STORES_FILE: process.env.DORY_APP_OBJECT_STORES_FILE,
            DORY_APP_CATALOG_URL: process.env.DORY_APP_CATALOG_URL,
            DORY_APP_CATALOG_PUBLIC_KEY: process.env.DORY_APP_CATALOG_PUBLIC_KEY,
            NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        },
        execArgv: [],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    state.child = child;
    return new Promise<AppHost>((resolve, reject) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
        const reset = () => {
            clearTimeout(timer);
            if (child === state.child) {
                state.child = undefined;
                state.ready = undefined;
            }
            reject(new Error('APP_HOST_UNAVAILABLE'));
        };
        child.once('error', reset);
        child.once('exit', reset);
        child.once('message', (message: { type: string; token: string }) => {
            if (message.type !== 'ready' || !message.token) return;
            clearTimeout(timer);
            child.unref();
            child.channel?.unref();
            resolve(connectHost(join(storage, 'run', 'host.sock'), message.token));
        });
    });
}

export async function getAppHost(): Promise<AppHost> {
    if (!isServerAppsEnabled()) throw new Error('APP_HOST_UNAVAILABLE');
    return (state.ready ??= start());
}

export function stopAppHost() {
    if (state.child?.connected) state.child.disconnect();
}
