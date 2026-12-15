// After yarn electron:compile, optionally pass the root of an unpacked app.
// node_modules/.bin/electron scripts/acceptance/app-health-smoke.mjs [app-root]
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, protocol, session } from 'electron';
import { manifestSchema } from '@getdory/app-protocol';

import { AppResources } from '../../apps/electron/dist-electron/main/apps/protocol.js';

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dory-health-')));
app.setPath('userData', temp);
app.dock?.hide();
app.on('window-all-closed', () => {}); // Each probe destroys its own hidden window.
protocol.registerSchemesAsPrivileged([{ scheme: 'dory-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const memory = fileURLToPath(new URL('../../tests/fixtures/apps/memory/', import.meta.url));
const resources = new AppResources();

async function checkApp(root) {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(root, 'dory.manifest.json'), 'utf8')));
    for (const mode of ['full', 'composed']) {
        await resources.health(root, { ...manifest, workspace: { ...manifest.workspace, mode } });
        assert.equal(BrowserWindow.getAllWindows().length, 0);
        console.log('Passed entry and all local pages:', manifest.id, mode);
    }
    return manifest;
}

// Send ready only if the probe has a valid desktop origin but no access to a
// real connection. The real SDK also checks the parent's source and origin.
const handshake = `<div>Test view</div><script>
    if (window.electron || window.doryApps || window.authBridge || window.require) throw Error('unexpected desktop API');
    window.onmessage = event => {
        if (event.source !== window.parent || !event.origin.startsWith('http://127.0.0.1:') || event.data?.type !== 'dory:connect') return;
        const port = event.ports[0];
        port.onmessage = ({ data }) => {
            if (data.id === 'ctx' && data.error === 'FORBIDDEN') port.postMessage({ id: 'ready', method: 'ready', params: {} });
        };
        port.postMessage({ id: 'ctx', method: 'getContext', params: {} });
    };
    window.parent.postMessage({ type: 'dory:hello', apiVersion: 1 }, '*');
</script>`;

async function checkIsolation(manifest) {
    let requests = 0;
    const trap = createServer((_request, response) => {
        requests++;
        response.end();
    });
    await new Promise((resolve, reject) => {
        trap.once('error', reject);
        trap.listen(0, '127.0.0.1', resolve);
    });
    try {
        const endpoint = 'http://127.0.0.1:' + trap.address().port + '/api/desktop/app-context';
        const root = join(temp, 'probe');
        const out = join(root, manifest.ui.root);
        await mkdir(join(out, 'history'), { recursive: true });
        await writeFile(join(out, 'index.html'), '<img src="' + endpoint + '">' + handshake);
        const history = join(out, 'history/index.html');
        await writeFile(history, handshake);
        await resources.health(root, manifest);
        assert.equal(requests, 0);
        console.log('Passed isolated iframe, denied context and blocked loopback HTTP');

        // A working entry page must not mask an unusable secondary view.
        for (const [name, html] of [
            ['missing script', handshake + '<script src="/missing.js"></script>'],
            ['missing stylesheet', handshake + '<link rel="stylesheet" href="/missing.css">'],
            ['uncaught exception', handshake + '<script>throw new Error("failed")</script>'],
            ['incompatible handshake and ready timeout', handshake.replace('apiVersion: 1', 'apiVersion: 2')],
        ]) {
            await writeFile(history, html);
            await assert.rejects(resources.health(root, manifest), { message: 'APP_HEALTH_FAILED' });
            assert.equal(BrowserWindow.getAllWindows().length, 0);
            console.log('Rejected', name);
        }
        assert.equal(requests, 0);
        assert.equal(await session.defaultSession.protocol.isProtocolHandled('http'), false);
    } finally {
        trap.close();
    }
}

app.whenReady().then(async () => {
    let status = 0;
    try {
        resources.register();
        const fixture = await checkApp(memory);
        if (process.argv[2]) await checkApp(realpathSync(process.argv[2]));
        await checkIsolation(fixture);
    } catch (error) {
        console.error(error);
        status = 1;
    } finally {
        await rm(temp, { recursive: true, force: true });
        app.exit(status);
    }
});
