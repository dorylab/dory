// Local test key only. Never set a release build's trust root to this public key.
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

await mkdir('.tmp', { recursive: true, mode: 0o700 });
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
await writeFile('.tmp/p0-ed25519.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
await writeFile('.tmp/p0-ed25519.pub', publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx', mode: 0o600 });
