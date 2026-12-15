import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from '@playwright/test';
import { appContentSecurity } from '../../apps/web/lib/apps/content-security.ts';

async function bundle(contents) {
    const result = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' });
    return result.outputFiles[0].text;
}

const base = '/dory-app/test.notes/1.0.0';
const host = await bundle(`
    import { mountFrame } from './apps/web/lib/apps/frame.ts';
    const frame = document.querySelector('iframe');
    window.connections = 0;
    mountFrame(frame, '${base}', '/notes/', port => {
        window.connections++;
        port.onmessage = ({data}) => {
            if (data.method === 'ready') port.postMessage({id:data.id});
            else if (data.method === 'getContext') port.postMessage({id:data.id,result:{connectionName:'Authorized'}});
            else window.result = data;
        };
    });
`);
const app = await bundle(`
    import {createDoryApp} from './packages/app-sdk/dist/index.js';
    async function run() {
        const origin = new URL(location.href).origin;
        const nonce = location.hash.split('=')[1];
        const greet = nonce => parent.postMessage({type:'dory:hello',apiVersion:1,nonce},origin,[new MessageChannel().port1]);
        greet('forged');
        const sdk = await createDoryApp();
        await sdk.app.ready();
        greet(nonce);
        const context = await sdk.app.getContext();
        let cookies=false, storage=false, api=false;
        try {cookies = !!document.cookie;} catch {}
        try {storage = !!localStorage;} catch {}
        try {api = (await fetch('/api/apps')).ok;} catch {}
        await sdk.storage.set({name:context.connectionName,cookies,storage,api,origin:window.origin});
    }
    run();
`);
for (const browserType of [chromium, firefox, webkit]) {
    test(browserType.name() + ' isolates same-site application frames and consumes one handshake', async t => {
        const browser = await browserType.launch();
        t.after(() => browser.close());
        let apiCalls = 0;
        const server = createServer((req, res) => {
            if (req.url === '/') {
                res.setHeader('Content-Type', 'text/html');
                res.setHeader('Set-Cookie', 'secret=guarded; Path=/; SameSite=Lax');
                res.end('<iframe sandbox="allow-scripts"></iframe><script src="/host.js"></script>');
            } else if (req.url === '/host.js' || req.url === base + '/app.js') {
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Content-Type', 'text/javascript');
                res.end(req.url === '/host.js' ? host : app);
            } else if (req.url === base + '/notes/') {
                if (!req.headers.cookie?.includes('secret=guarded')) return res.writeHead(403).end();
                res.setHeader('Content-Security-Policy', appContentSecurity(origin, 'test.notes', '1.0.0'));
                res.setHeader('Content-Type', 'text/html');
                res.end('<script src="' + base + '/app.js"></script>');
            } else {
                if (req.url === '/api/apps') apiCalls++;
                res.writeHead(404).end();
            }
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => {
            server.closeAllConnections();
            server.close();
        });
        const origin = 'http://127.0.0.1:' + server.address().port;
        const page = await browser.newPage();
        page.on('pageerror', e => t.diagnostic(e.message));
        await page.goto(origin);
        await page.waitForFunction(() => window.result, undefined, { timeout: 10000 });
        assert.equal(await page.evaluate(() => window.connections), 1);
        assert.deepEqual(await page.evaluate(() => window.result.params.state), { name: 'Authorized', origin: 'null', storage: false, cookies: false, api: false });
        assert.equal(apiCalls, 0);
    });
}
