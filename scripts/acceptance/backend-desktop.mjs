// node scripts/acceptance/backend-desktop.mjs [path/to/a/disposable/Dory.app]
// Exercise the exact portable Backend probe in the signed Electron helper, without modifying the signed bundle.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { _electron } from 'playwright';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
const bundle = await realpath(process.argv[2] ?? 'apps/electron/dist/mac-arm64/Dory.app');
assert(!bundle.includes('/Applications/'), 'Use a disposable test build, never an installed Dory');
execFileSync('codesign', ['--verify', '--strict', '--deep', bundle]);
for (const path of [bundle, join(bundle, 'Contents/Frameworks/Dory Helper.app')]) {
    const signature = spawnSync('codesign', ['-d', '--verbose=4', path], { encoding: 'utf8' });
    assert.equal(signature.status, 0, signature.stderr);
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
}

const id = 'com.dory.test.backend.' + randomUUID();
const scheme = 'dory-backend-' + randomUUID();
const version = JSON.parse(await readFile('apps/electron/package.json', 'utf8')).devDependencies.electron;
const desktop = await _electron.launch({
    executablePath: join(bundle, 'Contents/MacOS/Dory'),
    timeout: 90000,
    env: {
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: 'en_US.UTF-8',
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        DORY_DISTRIBUTION: 'beta',
        DORY_ELECTRON_APP_ID: id,
        DORY_PROTOCOL_SCHEME: scheme,
    },
});
let profile;
try {
    const host = await desktop.evaluate(({ app }) => ({
        profile: app.getPath('userData'),
        packaged: app.isPackaged,
        version: process.versions.electron,
    }));
    assert.equal(basename(host.profile), id);
    profile = host.profile;
    assert.equal(host.packaged, true);
    assert.equal(host.version, version);
    const entry = join(profile, 'data/apps/backend-probe.cjs');
    await build({
        stdin: {
            resolveDir: process.cwd(),
            contents: `
                import { probe } from './packages/app-host/tests/backend-probe.mjs';
                process.parentPort.once('message', async () => {
                    try {
                        const stats = await probe();
                        process.parentPort.postMessage({ stats, pid: process.pid });
                    } catch (error) {
                        process.parentPort.postMessage({ error: error.stack ?? String(error) });
                    }
                });
            `,
        },
        platform: 'node',
        format: 'cjs',
        bundle: true,
        outfile: entry,
    });

    const result = await desktop.evaluate(async ({ app, utilityProcess }, entry) => {
        await app.whenReady();
        return new Promise((resolve, reject) => {
            const child = utilityProcess.fork(entry, [], { serviceName: 'Dory Backend probe', env: { LANG: 'en_US.UTF-8' } });
            let response;
            const timer = setTimeout(() => {
                child.kill();
                reject(new Error('Backend probe timed out'));
            }, 30000);
            child.once('spawn', () => child.postMessage('start'));
            child.once('message', message => {
                response = message;
                child.kill();
            });
            child.once('exit', code => {
                clearTimeout(timer);
                if (!response?.stats || response.pid === process.pid) reject(new Error(response?.error ?? 'Probe failed to return stats in a separate process, exit ' + code));
                else resolve(response.stats);
            });
        });
    }, entry);
    assert.equal(await desktop.evaluate(({ app }) => app.isReady()), true);
    console.log(JSON.stringify({ electron: version, signedUtilityProcess: true, result }));
} finally {
    await desktop.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
    await desktop.close();
    if (profile) await rm(profile, { recursive: true, force: true });
}
