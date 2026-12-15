import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.txt': 'text/plain',
    '.html': 'text/html',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
};

export function assetType(filename: string) {
    return mime[path.extname(filename)];
}

// Input is decoded exactly once by the transport. An extensionless view path
// may have lost its trailing slash to the web server's canonical redirects.
export async function resolveAsset(uiRoot: string, pathname: string) {
    if (!pathname.startsWith('/') || /[\\:\x00-\x1f]/.test(pathname) || pathname.length > 1024) return null;
    const parts = pathname.slice(1).replace(/\/$/, '').split('/');
    if (pathname !== '/' && parts.some(part => !part || part.startsWith('.') || /\.asar$/i.test(part))) return null;
    const file = path.join(uiRoot, ...parts, path.extname(pathname) ? '' : 'index.html');
    const type = assetType(file);
    if (!type || !file.startsWith(uiRoot + path.sep)) return null;
    if ((await realpath(file).catch(() => null)) !== file || !(await stat(file).catch(() => null))?.isFile()) return null;
    return { path: file, type };
}
