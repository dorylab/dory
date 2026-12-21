import { createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const publicKey = process.env.DORY_APP_CATALOG_PUBLIC_KEY?.replace(/\\n/g, '\n').trim() || '';
const url = process.env.DORY_APP_CATALOG_URL || 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json';
if (new URL(url).protocol !== 'https:') throw new Error('App catalogs require HTTPS');
if (publicKey && (!publicKey.startsWith('-----BEGIN PUBLIC KEY-----') || createPublicKey(publicKey).asymmetricKeyType !== 'ed25519')) {
    throw new Error('Expected an Ed25519 public key (SPKI PEM)');
}

await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    entryPoints: { host: 'src/server/host.ts', driver: 'src/server/driver.ts', worker: '../app-runtime/src/runtimes/quickjs/worker.mjs' },
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    outExtension: { '.js': '.mjs' },
    outdir: '../../apps/web/dist-scripts/app-host',
    define: { BUILD_CATALOG: JSON.stringify({ url, publicKey }) },
    banner: { js: "import {createRequire as __createRequire} from 'node:module'; import {fileURLToPath as __fileURLToPath} from 'node:url'; import {dirname as __pathDirname} from 'node:path'; const require = __createRequire(import.meta.url); const __filename = __fileURLToPath(import.meta.url); const __dirname = __pathDirname(__filename);" },
});
