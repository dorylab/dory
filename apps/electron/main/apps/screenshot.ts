import { net } from 'electron';

// Keep Chromium's proxy and protocol handling. Only follow same-origin redirects
// and GitHub release assets, without session credentials.
export async function fetchScreenshot(source: string, limit: number): Promise<Buffer> {
    const origin = new URL(source);
    if (origin.protocol !== 'https:' || origin.username || origin.password) throw new Error('INVALID_REQUEST');
    const request = net.request({ url: source, credentials: 'omit', redirect: 'manual' });
    let redirects = 0;
    let size = 0;
    const chunks: Buffer[] = [];
    const signal = AbortSignal.timeout(15000);
    return new Promise<Buffer>((resolve, reject) => {
        const fail = () => {
            reject(new Error('CATALOG_UNAVAILABLE'));
            request.abort();
        };
        signal.addEventListener('abort', fail, { once: true });
        request.on('close', () => signal.removeEventListener('abort', fail));
        request.on('error', reject);
        request.on('redirect', (_status, _method, location) => {
            const url = URL.parse(location);
            if (!url || ++redirects > 5 || url.username || url.password) return fail();
            if (url.origin !== origin.origin && !(origin.hostname === 'github.com' && url.protocol === 'https:' && !url.port && url.hostname.endsWith('.githubusercontent.com')))
                return fail();
            request.followRedirect();
        });
        request.on('response', response => {
            if (response.statusCode !== 200) return fail();
            response.on('error', reject);
            response.on('aborted', fail);
            response.on('data', chunk => {
                size += chunk.length;
                if (size > limit) return fail();
                chunks.push(chunk);
            });
            response.on('end', () => resolve(Buffer.concat(chunks)));
        });
        request.end();
    });
}
