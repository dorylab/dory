const { buildSync } = require('esbuild');
const { writeFileSync } = require('node:fs');
const { createPublicKey } = require('node:crypto');
const { join } = require('node:path');

const outdir = join(__dirname, '../dist-electron/main/apps');
const publicKey = process.env.DORY_APP_CATALOG_PUBLIC_KEY?.replace(/\\n/g, '\n').trim() || '';
const url = process.env.DORY_APP_CATALOG_URL || 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json';
if (new URL(url).protocol !== 'https:') throw new Error('App catalogs require HTTPS');
if (publicKey && (!publicKey.startsWith('-----BEGIN PUBLIC KEY-----') || createPublicKey(publicKey).asymmetricKeyType !== 'ed25519')) {
    throw new Error('Expected an Ed25519 public key (SPKI PEM)');
}
if (!publicKey) console.warn('App catalog disabled. Set DORY_APP_CATALOG_PUBLIC_KEY at build time to enable signed installs.');
writeFileSync(join(outdir, 'trust.json'), JSON.stringify({ url, publicKey }));

// Bundle the isolated app modules and workspace imports. No plugin code is bundled.
buildSync({
    entryPoints: {
        'backend-worker': '../../packages/app-runtime/src/runtimes/quickjs/worker.mjs',
        index: 'main/apps/index.ts',
        child: 'main/apps/runtime/child.ts',
        'runtime/index': 'main/apps/runtime/index.ts',
        'runtime/child': 'main/apps/runtime/child.ts',
    },
    absWorkingDir: join(__dirname, '..'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    outdir,
    external: ['electron'],
    banner: { js: "import {createRequire as __createRequire} from 'node:module'; import {fileURLToPath as __fileURLToPath} from 'node:url'; import {dirname as __pathDirname} from 'node:path'; const require = __createRequire(import.meta.url); const __filename = __fileURLToPath(import.meta.url); const __dirname = __pathDirname(__filename);" },
});

// The runtime owner runs before the Next server and must not require the monorepo.
buildSync({
    entryPoints: [join(__dirname, '../main/local-runtime.ts')],
    outfile: join(__dirname, '../dist-electron/main/local-runtime.js'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
});
