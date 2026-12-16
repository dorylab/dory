import { copyFile } from 'node:fs/promises';
// The public tarball embeds the private runtime and its isolated worker.
// Neither the Dory workspace nor a separately installed JS engine is required.
import { build } from 'esbuild';

await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: { runtime: '../app-runtime/src/index.mjs', worker: '../app-runtime/src/runtimes/quickjs/worker.mjs' },
    outdir: 'dist',
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['@getdory/app-protocol'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
await copyFile(new URL('../app-runtime/src/index.d.mts', import.meta.url), new URL('dist/runtime.d.mts', import.meta.url));
