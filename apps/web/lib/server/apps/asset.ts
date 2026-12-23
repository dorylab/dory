import { readFile } from 'node:fs/promises';
import { isMacWebDevelopment } from '@dory/shared/runtime';

// macOS packages are built for a dedicated dory-app:// origin. In the Web
// sandbox their Vite assets must stay under the signed app's versioned path.
export function scopeMacAppAssets(source: string, type: string, appId: string, version: string) {
    const root = '/dory-app/' + appId + '/' + version + '/';
    if (type === 'text/html') return source.replace(/(\s(?:src|href|poster)\s*=\s*["'])\/(?!\/|dory-app\/)/gi, '$1' + root);
    if (type === 'text/css') return source.replace(/(url\(\s*["']?)\/(?!\/|dory-app\/)/gi, '$1' + root);
    if (type === 'text/javascript') return source.replace(/(["'`])\/assets\//g, '$1' + root + 'assets/');
    return source;
}

export async function readAppAsset(file: { path: string; type: string }, appId: string, version: string) {
    const bytes = await readFile(file.path);
    if (isMacWebDevelopment() && ['text/html', 'text/css', 'text/javascript'].includes(file.type)) {
        return scopeMacAppAssets(bytes.toString('utf8'), file.type, appId, version);
    }
    return new Uint8Array(bytes);
}
