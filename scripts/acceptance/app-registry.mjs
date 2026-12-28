// Portable launcher for reviewing the exact npm tarballs before publication.
// The release CLI and installed Dory have no dependency on this registry.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function servePackages(directory) {
    const packages = new Map();
    for (const { manifest, file, integrity } of JSON.parse(await readFile(path.join(directory, 'packages.json'), 'utf8'))) {
        if (!/^@getdory\/[a-z-]+$/.test(manifest.name) || path.basename(file) !== file) throw Error('Invalid kit index');
        const bytes = await readFile(path.join(directory, file));
        if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== integrity) throw Error('Corrupt npm package ' + file);
        packages.set('/' + manifest.name, { manifest, file, bytes, integrity });
    }
    let origin;
    const server = createServer((req, res) => {
        try {
            if (req.method !== 'GET') throw Error();
            const [key, archive] = decodeURIComponent(new URL(req.url, origin).pathname).split('/-/');
            const { manifest, file, bytes, integrity } = packages.get(key);
            res.setHeader('Cache-Control', 'no-store');
            if (archive === file) return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(bytes);
            const pkg = { ...manifest, dist: { tarball: origin + key + '/-/' + file, integrity } };
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(
                JSON.stringify({
                    name: pkg.name,
                    'dist-tags': { latest: pkg.version },
                    versions: { [pkg.version]: pkg },
                }),
            );
        } catch {
            res.writeHead(404).end();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    return { npmrc: '@getdory:registry=' + origin + '/', close: () => server.close() };
}

if (import.meta.main) {
    const server = await servePackages(import.meta.dirname);
    const temp = await mkdtemp(path.join(tmpdir(), 'dory-kit-'));
    try {
        const npmrc = path.join(temp, 'npmrc');
        await writeFile(npmrc, server.npmrc + '\n');
        const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
        const child = spawn(command, ['--yes', '@getdory/create-app@latest', ...process.argv.slice(2)], {
            stdio: 'inherit',
            env: {
                ...process.env,
                DORY_PORTABLE_APP_KIT: import.meta.dirname,
                npm_config_userconfig: npmrc,
                npm_config_cache: path.join(temp, 'cache'),
                npm_config_audit: 'false',
                npm_config_omit_lockfile_registry_resolved: 'true',
            },
        });
        const [code] = await once(child, 'close');
        process.exitCode = code ?? 1;
    } finally {
        server.close();
        await rm(temp, { recursive: true, force: true });
    }
}
