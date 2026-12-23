import assert from 'node:assert/strict';
import { AsyncResource } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { isAppCenterEnabledForServer, isServerAppsEnabled } from '@dory/shared/runtime';
import { scopeMacAppAssets } from '../../lib/server/apps/asset';
import { isLocalAppDevelopmentRequest, trackAppPeer } from '../../lib/server/apps/local-request';

test('server apps default on in supported Docker and Apple Silicon Web development environments and respect an explicit opt-out', t => {
    const { platform, arch, env } = process;
    t.after(() => {
        process.env = env;
        Object.defineProperties(process, { platform: { value: platform }, arch: { value: arch } });
    });
    function enabled(runtime: string, platform: string, arch: string, mode: 'development' | 'production', flag?: string) {
        Object.defineProperties(process, { platform: { value: platform }, arch: { value: arch } });
        process.env = { ...env, NODE_ENV: mode, DORY_RUNTIME: runtime, DORY_APPS_ENABLED: flag };
        return isServerAppsEnabled();
    }

    assert.equal(enabled('web', 'darwin', 'arm64', 'development'), true);
    trackAppPeer();
    function localRequest(req: Request, remoteAddress = '127.0.0.1') {
        return new AsyncResource('app-request').runInAsyncScope(() => {
            channel('http.server.request.start').publish({ request: { socket: { remoteAddress } } });
            return isLocalAppDevelopmentRequest(req);
        });
    }
    const local = new Request('http://localhost:3000/api/apps', { headers: { 'x-forwarded-host': 'localhost', 'x-forwarded-for': '127.0.0.1' } });
    assert.equal(isLocalAppDevelopmentRequest(local), false);
    assert.equal(localRequest(local, '192.0.2.1'), false);
    assert.equal(localRequest(local, '::ffff:127.0.0.1'), true);
    assert.equal(localRequest(local), true);
    assert.equal(localRequest(new Request('http://127.0.0.1:3000/api/apps')), true);
    assert.equal(localRequest(new Request('http://[::1]:3000/api/apps')), true);
    assert.equal(localRequest(new Request('https://localhost.example.test/api/apps')), false);
    assert.equal(enabled('web', 'darwin', 'arm64', 'development', 'true'), true);
    assert.equal(enabled('web', 'darwin', 'arm64', 'development', 'false'), false);
    assert.equal(enabled('web', 'darwin', 'arm64', 'production'), false);
    assert.equal(localRequest(local), false);
    assert.equal(enabled('web', 'darwin', 'arm64', 'production', 'true'), false);
    assert.equal(enabled('web', 'darwin', 'x64', 'development', 'true'), false);
    assert.equal(enabled('docker', 'darwin', 'arm64', 'development', 'true'), false);
    assert.equal(enabled('headless', 'darwin', 'arm64', 'development', 'true'), false);
    assert.equal(enabled('desktop', 'darwin', 'arm64', 'development', 'true'), false);
    assert.equal(isAppCenterEnabledForServer(), true);
    assert.equal(enabled('web', 'linux', 'arm64', 'development'), false);
    assert.equal(localRequest(local), false);
    assert.equal(enabled('web', 'linux', 'arm64', 'production', 'true'), true);
    assert.equal(enabled('web', 'linux', 'x64', 'production'), false);
    assert.equal(enabled('docker', 'linux', 'x64', 'production'), true);
    assert.equal(enabled('docker', 'linux', 'arm64', 'production'), true);
    assert.equal(enabled('docker', 'linux', 'arm64', 'production', 'false'), false);
    assert.equal(enabled('docker', 'linux', 'arm', 'production'), false);
    assert.equal(enabled('docker', 'darwin', 'arm64', 'production'), false);
    assert.equal(enabled('headless', 'linux', 'x64', 'production'), false);
    assert.equal(enabled('docker', 'linux', 'x64', 'production', 'true'), true);
});

test('macOS Vite assets resolve within the versioned Web sandbox', () => {
    const scope = (source: string, type: string) => scopeMacAppAssets(source, type, 'local.example', '1.2.3');
    const root = '/dory-app/local.example/1.2.3/';
    const html = '<script type="module" src="/assets/main.js"></script><link href="/assets/main.css">';
    const scoped = `<script type="module" src="${root}assets/main.js"></script><link href="${root}assets/main.css">`;
    assert.equal(scope(html, 'text/html'), scoped);
    assert.equal(scope(scoped, 'text/html'), scoped);
    const unchanged = '<img src="data:image/png;base64,AA"><img src="./icon.png"><a href="//example.test/">';
    assert.equal(scope(unchanged, 'text/html'), unchanged);
    assert.equal(scope('url("/fonts/ui.woff2")', 'text/css'), `url("${root}fonts/ui.woff2")`);
    assert.equal(scope('import("/assets/chunk.js")', 'text/javascript'), `import("${root}assets/chunk.js")`);
});
