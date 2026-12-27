import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('real Electron tray and isolated IPC on the local platform', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'dory-report-tray-'));
    try {
        const build = join(scratch, 'apps/electron/dist-electron');
        const profile = join(scratch, 'profile');
        for (const directory of [build, profile, join(scratch, 'apps/web/public')]) mkdirSync(directory, { recursive: true });
        symlinkSync(resolve('node_modules'), join(scratch, 'node_modules'), 'junction');
        copyFileSync('apps/web/public/favicon-32x32.png', join(scratch, 'apps/web/public/favicon-32x32.png'));
        writeFileSync(join(scratch, 'apps/electron/package.json'), JSON.stringify({ name: 'dory-report-test', type: 'module' }));
        execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--project', 'apps/electron/tsconfig.json', '--outDir', build, '--pretty', 'false'], {
            timeout: 120000,
        });
        execFileSync(require('electron'), ['--user-data-dir=' + profile, 'tests/desktop/fixtures/report-background.mjs'], {
            timeout: 60000,
            env: { ...process.env, DORY_REPORT_TEST_HOME: profile, DORY_REPORT_TEST_BUILD: build, HOME: profile },
        });
    } finally {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 2 });
    }
});
