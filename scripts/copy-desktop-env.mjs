// Only copy settings intended for distribution. A server .env can include OAuth
// secrets, database URLs and even private keys inside multiline assignments.
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';

const [source, destination] = process.argv.slice(2);
const desktopSettings = new Set([
    'BETTER_AUTH_URL',
    'DB_TYPE',
    'DORY_RUNTIME',
    'DORY_CLOUD_API_URL',
    'DORY_ELECTRON_ORIGIN',
    'DORY_GITHUB_BROKER_URL',
    'DORY_APP_CATALOG_PUBLIC_KEY',
    'DORY_APP_CATALOG_URL',
    // These two are public installed-app parameters, separate from the Web OAuth client.
    'GOOGLE_DRIVE_DESKTOP_CLIENT_ID',
    'GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET',
]);
const expected = Object.entries(parse(readFileSync(source))).filter(([key]) => desktopSettings.has(key) || key.startsWith('NEXT_PUBLIC_'));
const filtered = expected.map(([key, value]) => key + '=' + JSON.stringify(value) + '\n').join('');
if (JSON.stringify(Object.entries(parse(filtered))) !== JSON.stringify(expected)) throw new Error('Failed to prepare desktop environment configuration.');
writeFileSync(destination, filtered);
