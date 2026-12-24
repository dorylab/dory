import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const copy = fileURLToPath(new URL('../copy-desktop-env.mjs', import.meta.url));

test('packaging retains the installed-app Drive client and discards server credentials, including multiline keys and comments', t => {
    const dir = mkdtempSync(join(tmpdir(), 'dory-desktop-env-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = join(dir, 'input.env');
    const destination = join(dir, 'output.env');
    writeFileSync(
        source,
        [
            'DORY_RUNTIME=desktop',
            'BETTER_AUTH_URL=https://example.test # server-only',
            'DORY_CLOUD_API_URL=https://example.test/api',
            'NEXT_PUBLIC_DORY_RUNTIME=desktop',
            'DORY_GITHUB_BROKER_URL=https://github.example.test',
            'GOOGLE_DRIVE_DESKTOP_CLIENT_ID=installed-app',
            'GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET=installed-parameter',
            'DORY_APP_CATALOG_PUBLIC_KEY="public\\nkey"',
            'GOOGLE_DRIVE_CLIENT_ID=server-only',
            'GOOGLE_DRIVE_CLIENT_SECRET=server-only',
            'GOOGLE_DRIVE_REDIRECT_URI=https://server-only',
            'DS_SECRET_KEY=server-only',
            'export BETTER_AUTH_SECRET=server-only',
            'DATABASE_URL=server-only',
            'DORY_AI_API_KEY=server-only',
            'LANGFUSE_PUBLIC_KEY=server-only',
            'LANGFUSE_SECRET_KEY=server-only',
            'NOTION_CLIENT_SECRET=server-only',
            'GITHUB_APP_CLIENT_SECRET=server-only',
            'GITHUB_APP_WEBHOOK_SECRET=server-only',
            'GITHUB_APP_PRIVATE_KEY="server-only',
            'NEXT_PUBLIC_NOT_A_SETTING=server-only',
            'server-only"',
            'NEW_PROVIDER=server-only',
            '# SECRET=server-only',
        ].join('\r\n'),
    );
    execFileSync(process.execPath, [copy, source, destination]);
    const contents = readFileSync(destination, 'utf8');
    assert.equal(contents.includes('server-only'), false);
    assert.deepEqual(parse(contents), {
        DORY_RUNTIME: 'desktop',
        BETTER_AUTH_URL: 'https://example.test',
        DORY_CLOUD_API_URL: 'https://example.test/api',
        NEXT_PUBLIC_DORY_RUNTIME: 'desktop',
        DORY_GITHUB_BROKER_URL: 'https://github.example.test',
        GOOGLE_DRIVE_DESKTOP_CLIENT_ID: 'installed-app',
        GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET: 'installed-parameter',
        DORY_APP_CATALOG_PUBLIC_KEY: 'public\nkey',
    });
});
