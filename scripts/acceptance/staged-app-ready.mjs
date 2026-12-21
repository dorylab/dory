// The staged host supplies all assets through its real private RPC. A browser
// intercepts requests locally so neither server needs a reachable network port.
export async function ready(browser, source, asset) {
    const page = await browser.newPage();
    const origin = 'https://app-host.test';
    try {
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
            if (!url.pathname.startsWith(source.prefix + '/')) return route.abort();
            const file = await asset(url.pathname.slice(source.prefix.length));
            if (!file) return route.abort();
            const headers = { 'Access-Control-Allow-Origin': '*' };
            if (file.type === 'text/html')
                headers['Content-Security-Policy'] =
                    "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; base-uri 'none'; script-src " +
                    origin +
                    source.prefix +
                    "/; style-src 'unsafe-inline' " +
                    origin +
                    source.prefix +
                    '/; img-src data: blob:';
            await route.fulfill({ contentType: file.type, body: Buffer.from(file.body, 'base64'), headers });
        });
        await page.goto(origin);
        for (const path of source.paths) {
            await page.evaluate(
                ({ prefix, path, apiVersion }) =>
                    new Promise((resolve, reject) => {
                        const frame = document.createElement('iframe');
                        frame.setAttribute('sandbox', 'allow-scripts');
                        const nonce = crypto.randomUUID();
                        const timer = setTimeout(() => reject(Error('Missing SDK readiness for ' + prefix + path)), 15000);
                        const hello = e => {
                            if (
                                e.source !== frame.contentWindow ||
                                e.origin !== 'null' ||
                                e.data?.type !== 'dory:hello' ||
                                e.data.apiVersion !== apiVersion ||
                                e.data.nonce !== nonce
                            )
                                return;
                            window.removeEventListener('message', hello);
                            const port = e.ports[0];
                            port.onmessage = ({ data }) => {
                                if (data.method !== 'ready') return;
                                clearTimeout(timer);
                                port.postMessage({ id: data.id, result: null });
                                frame.remove();
                                resolve();
                            };
                        };
                        window.addEventListener('message', hello);
                        frame.src = prefix + path + '#dory-nonce=' + nonce;
                        document.body.appendChild(frame);
                    }),
                { prefix: source.prefix, path, apiVersion: source.apiVersion ?? 1 },
            );
        }
        console.log('Verified staged SDK handshake', source.prefix, source.paths.join(', '));
    } finally {
        await page.close();
    }
}
