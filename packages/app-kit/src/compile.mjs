import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { build, transformWithOxc } from 'vite';
import { appViteConfig, frontendPublicFiles } from './vite.mjs';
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

// All requests remain on the host's isolated asset origin. Split App away
// from the provider and the single shared React runtime. Only that boundary
// can be imported again without creating a second SDK connection.
async function viteAssets(project, pages) {
    const config = await appViteConfig(project, 'build', 'development');
    const root = config.root;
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
        ...config,
        base: '/',
        plugins: [plugin, ...config.plugins],
        define: { ...config.define, 'process.env.NODE_ENV': '"development"' },
        build: {
            ...config.build,
            minify: false,
            target: 'esnext',
            cssCodeSplit: false,
            rolldownOptions: {
                ...config.build.rolldownOptions,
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
    const assets = await frontendPublicFiles(project);
    if (assets['/dory-refresh.js']) throw issue('PRIVATE_IMPORT', 'dory-refresh.js');
    assets['/dory-refresh.js'] = await preamble();
    for (const file of built.output) {
        if (assets['/' + file.fileName]) throw issue('PRIVATE_IMPORT', file.fileName);
        assets['/' + file.fileName] = Buffer.from(file.type === 'chunk' ? file.code : file.source).toString('base64');
    }
    return assets;
}

export function pages(manifest) {
    return [...new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(view => (view.path ? [view.path] : []))])];
}

export async function compile(root, signal, manifest) {
    signal?.throwIfAborted();
    const assets = await viteAssets(root, pages(manifest));
    signal?.throwIfAborted();
    return assets;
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
