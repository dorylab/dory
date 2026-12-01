/* eslint-disable @typescript-eslint/no-require-imports -- Polars expects the native binding as synchronous CommonJS exports. */
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');

function loadBinding() {
    const appAsset = path.join(process.cwd(), '.dory-native/polars.node.gz');
    const compressed = readFileSync(existsSync(appAsset) ? appAsset : path.join(process.cwd(), 'apps/web/.dory-native/polars.node.gz'));
    const directory = mkdtempSync(path.join(tmpdir(), 'dory-polars-'));
    try {
        const binding = path.join(directory, 'polars.node');
        writeFileSync(binding, gunzipSync(compressed), { mode: 0o600 });
        // The OS keeps the mapped addon alive after the temporary file is unlinked.
        const addon = { exports: {} };
        process.dlopen(addon, binding);
        return addon.exports;
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

// Instrumentation and route bundles can have separate module caches in one process.
const cacheKey = Symbol.for('@dory/vercel-polars-binding');
module.exports = globalThis[cacheKey] ??= loadBinding();
