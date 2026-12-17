import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { expect } from '@playwright/test';

// An isolated, unsigned host exercises the current checkout before a signed
// release exists. Never connect a test project to an existing Dory database.
export async function developmentHost(base, registerChild, { cwd = path.resolve('apps/web'), timeout = 90000 } = {}) {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = String(server.address().port);
    const origin = 'http://127.0.0.1:' + port;
    server.close();
    const secret = randomBytes(32).toString('base64url');
    const env = {
        ...process.env,
        DB_TYPE: 'pglite',
        PGLITE_DB_PATH: path.join(base, 'pglite'),
        DORY_DESKTOP_USER_DATA_PATH: path.join(base, 'runtime'),
        DORY_ARTIFACTS_FILESYSTEM_DIR: path.join(base, 'artifacts'),
        DORY_DEMO_RESOURCE_CACHE_DIR: path.join(base, 'demo'),
        DORY_LOCAL_FILES_STORAGE_DIR: path.join(base, 'files'),
        DORY_LOCAL_RUNTIME_SECRET: secret,
        DORY_RUNTIME: 'desktop',
        NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
        BETTER_AUTH_URL: origin,
        TRUSTED_ORIGINS: origin,
        NEXT_TELEMETRY_DISABLED: '1',
    };
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/dev-bootstrap.ts'], { cwd, env });
    const web = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', port], {
        cwd,
        env,
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    registerChild(web);
    await expect
        .poll(
            async () =>
                web.exitCode ??
                fetch(origin).then(
                    res => res.ok,
                    () => false,
                ),
            { timeout },
        )
        .toBe(true);
    return { DORY_LOCAL_RUNTIME_SECRET: secret, ELECTRON_START_URL: origin };
}
