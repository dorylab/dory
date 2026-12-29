// Disposable Electron Main for the orders starter. Use the real Work IPC and
// utility process runtime, with a single test-owned connection and no login UI.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { bindAppAgents } from '../../apps/electron/main/app-agent-ipc.ts';
import { runDesktopAgent } from '../../apps/electron/main/apps/work-agent.ts';
import { DriverRuntime } from '../../apps/electron/main/apps/runtime/index.ts';

async function testMain() {
    app.setPath('userData', join(import.meta.dirname, 'profile'));
    await app.whenReady();
    const { manifest, config, node, root } = JSON.parse(await readFile(join(import.meta.dirname, 'source.json'), 'utf8'));
    const installed = { root: join(import.meta.dirname, 'extracted'), manifest };
    const connection = { id: 'app_orders', name: manifest.name, appId: manifest.id, driverId: manifest.driver.id, configVersion: 1 };
    const secret = randomBytes(32).toString('base64');
    let revoked = false;
    const host = {
        organizationId: 'org',
        sqlRead: true,
        sqlWrite: false,
        drivers: new DriverRuntime(() => {}),
        store: {
            list: () => (revoked ? [] : [connection]),
            resolve(id) {
                assert.ok(!revoked);
                assert.equal(id, connection.id);
                return { connection };
            },
        },
        manager: {
            get(id) {
                assert.equal(id, manifest.id);
                return installed;
            },
        },
        config: () => config,
        reauthorize: async () => assert.ok(!revoked),
    };
    // Close the first standalone service before opening its PGlite directory in a fresh process.
    for (const boot of ['seed', 'restart']) {
        const child = fork(join(root, 'scripts/acceptance/app-kit-orders-child.mjs'), [import.meta.dirname, boot], {
            cwd: join(root, 'apps/web'),
            execPath: node,
            execArgv: ['--import', 'tsx'],
            stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
            timeout: 180000,
            env: {
                NODE_ENV: 'production',
                DORY_RUNTIME: 'desktop',
                NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
                HOME: import.meta.dirname,
                TMPDIR: import.meta.dirname,
                DS_SECRET_KEY: secret,
            },
        });
        let stage = boot;
        const calls = [];
        child.on('message', message => {
            if (message?.type !== 'orders:test-stage') return;
            stage = message.stage;
            if (stage === 'revoked') revoked = true;
            child.send({ type: 'orders:ready', stage });
        });
        bindAppAgents(child, {
            async readLanceAgent() {
                assert.fail('unexpected specialized call');
            },
            async runPluginAgent(user, org, plugin, signal) {
                calls.push({ stage, operation: plugin.operation, method: plugin.call?.method });
                assert.equal(user, 'user');
                assert.equal(org, host.organizationId);
                return runDesktopAgent(host, { plugin }, signal);
            },
        });
        const [code] = await once(child, 'exit');
        assert.equal(code, 0);
        if (boot === 'restart') {
            assert.deepEqual(
                calls.filter(call => call.stage === 'restart' && call.operation === 'read').map(call => call.method),
                ['listTables', 'describeTable'],
            );
            assert.deepEqual(
                calls.filter(call => call.stage === 'switched'),
                [],
                'a mismatched Desktop identity must not contact Main',
            );
            const denied = calls.filter(call => call.stage === 'revoked');
            assert.ok(revoked && denied.length >= 2 && denied.every(call => call.operation === 'list'), 'revoked connections cannot open a driver');
            console.log('Electron Knowledge IPC passed: two standalone processes, one overdue metadata check, switched identity and revocation denied', connection.driverId);
        } else {
            assert.equal(calls.filter(call => call.method === 'describeTable').length, 1);
        }
    }
}

testMain().then(
    () => app.exit(0),
    error => {
        console.error(error);
        app.exit(1);
    },
);
