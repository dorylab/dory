import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build as bundle } from 'esbuild';
import { build, transformWithOxc } from 'vite';
import { frontendBoundary } from './backend.mjs';
import { issue } from './i18n.mjs';

let runtime;
async function preamble() {
    if (!runtime) {
        const { outputFiles } = await bundle({
            entryPoints: [fileURLToPath(new URL('refresh.mjs', import.meta.url))],
            bundle: true,
            write: false,
            define: { 'process.env.NODE_ENV': '"development"' },
        });
        runtime = Buffer.from(outputFiles[0].contents).toString('base64');
    }
    return runtime;
}

export const isNext = root => ['js', 'ts', 'mjs'].some(ext => existsSync(join(root, 'frontend', 'next.config.' + ext)));

async function nextAssets(root, signal) {
    await promisify(execFile)('npm', ['--prefix', 'frontend', 'run', 'build'], {
        cwd: root,
        env: { ...process.env, NODE_ENV: 'production', DORY_APP_BASE_PATH: '', NEXT_TELEMETRY_DISABLED: '1' },
        signal,
        maxBuffer: 4 * 1024 * 1024,
    });
    const dir = join(root, 'frontend/out');
    if ((await realpath(dir)) !== dir) throw issue('INVALID_EXPORT');
    const assets = {};
    for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (file.isSymbolicLink()) throw issue('LINK_IN_EXPORT');
        if (!file.isFile()) continue;
        const path = join(file.parentPath, file.name);
        const key = relative(dir, path).split(sep);
        if (key.some(part => part.startsWith('.')) || path.endsWith('.map')) continue;
        assets['/' + key.join('/')] = await readFile(path, 'base64');
    }
    return assets;
}

// All requests remain on the host's isolated asset origin. Split App away
// from the provider and the single shared React runtime. Only that boundary
// can be imported again without creating a second SDK connection.
async function viteAssets(root, pages) {
    const app = join(root, 'src/App.tsx');
    const input = Object.fromEntries(pages.map((path, i) => [i ? 'page-' + i : 'index', join(root, path, 'index.html')]));
    if (existsSync(app)) input.app = app;
    const plugin = {
        name: 'dory:refresh',
        enforce: 'pre',
        async transform(source, id) {
            if (!id.startsWith(join(root, 'src') + '/') || !/\.[tj]sx$/.test(id) || id === join(root, 'src/main.tsx')) return;
            const file = relative(root, id);
            const { code } = await transformWithOxc(source, file, {
                jsx: { runtime: 'automatic', development: true, refresh: { refreshReg: '__doryRegister', refreshSig: '__dorySignature' } },
            });
            return [
                'const __doryRegister = (component, id) => window.__doryRefresh.register(component, ' + JSON.stringify(file + ':') + ' + id);',
                'const __dorySignature = window.__doryRefresh.createSignatureFunctionForTransform;',
                code,
            ].join('\n');
        },
        transformIndexHtml() {
            return [{ tag: 'script', injectTo: 'head-prepend', attrs: { crossorigin: 'anonymous', src: '/dory-refresh.js' } }];
        },
    };
    const built = await build({
        root,
        mode: 'development',
        base: '/',
        publicDir: false,
        // Keep locally linked providers in the stable vendor chunk too.
        resolve: { preserveSymlinks: true, dedupe: ['react', 'react-dom'] },
        plugins: [frontendBoundary(root), plugin],
        logLevel: 'silent',
        define: { 'process.env.NODE_ENV': '"development"' },
        build: {
            write: false,
            minify: false,
            target: 'esnext',
            cssCodeSplit: false,
            rolldownOptions: {
                input,
                output: {
                    entryFileNames: 'assets/[name].js',
                    chunkFileNames: 'assets/[name].js',
                    assetFileNames: 'assets/[name][extname]',
                    codeSplitting: { groups: [{ name: 'vendor', test: /node_modules/ }] },
                },
            },
        },
    });
    const assets = { '/dory-refresh.js': await preamble() };
    for (const file of built.output) {
        assets['/' + file.fileName] = Buffer.from(file.type === 'chunk' ? file.code : file.source).toString('base64');
    }
    return assets;
}

export function pages(manifest) {
    return [...new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(view => (view.path ? [view.path] : []))])];
}

export async function compile(root, signal, manifest) {
    return isNext(root) ? nextAssets(root, signal) : viteAssets(root, pages(manifest));
}

export function refresh(previous, assets, revision) {
    if (!previous || !assets['/dory-refresh.js']) return;
    let css = false;
    let js = false;
    for (const name of new Set([...Object.keys(previous), ...Object.keys(assets)])) {
        if (previous[name] === assets[name]) continue;
        if (!previous[name] || !assets[name]) return;
        if (name === '/assets/app.js' && Buffer.from(assets[name], 'base64').includes('__doryRefresh.register')) js = true;
        else if (name.endsWith('.css')) css = true;
        else return;
    }
    return { type: 'dory:refresh', revision, css, js };
}
