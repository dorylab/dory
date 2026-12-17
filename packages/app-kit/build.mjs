import { copyFile } from 'node:fs/promises';
// The public tarball embeds the private runtime and its isolated worker.
// Neither the Dory workspace nor a separately installed JS engine is required.
import { build } from 'esbuild';

await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: { runtime: '../app-runtime/src/index.mjs', worker: '../app-runtime/src/runtimes/quickjs/worker.mjs', 'snapshot-sql': '../app-host/src/runtime/snapshot-sql.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['@getdory/app-protocol'],
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
});
await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ['src/browser.mjs'],
    outfile: 'dist/browser.mjs',
    bundle: true,
    platform: 'browser',
    format: 'esm',
});
await copyFile(new URL('../app-runtime/src/index.d.mts', import.meta.url), new URL('dist/runtime.d.mts', import.meta.url));
