// Stage the real App Host and a signed temporary catalog in both Linux architectures.
// No Docker socket is visible to the app. No source checkout or registry access inside the test.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = await mkdtemp(join(tmpdir(), 'dory-backend-'));
try {
    const host = 'apps/web/dist-scripts/app-host';
    const tests = 'packages/app-host/tests';
    await mkdir(join(root, tests), { recursive: true });
    await cp('tests/fixtures/apps/memory', join(root, 'tests/fixtures/apps/memory'), { recursive: true });
    await cp(host, join(root, host), { recursive: true });
    await cp(join(host, 'worker.mjs'), join(root, tests, 'worker.mjs'));
    await build({
        entryPoints: { server: tests + '/server.test.mjs', backend: tests + '/backend.test.mjs' },
        outdir: join(root, tests),
        outExtension: { '.js': '.mjs' },
        platform: 'node',
        format: 'esm',
        bundle: true,
        target: 'node24',
        banner: { js: "import {createRequire as __createRequire} from 'node:module'; const require = __createRequire(import.meta.url);" },
    });
    for (const arch of ['arm64', 'amd64']) {
        console.log('linux/' + arch);
        execFileSync(
            'docker',
            [
                'run',
                '--rm',
                '--network',
                'none',
                '--platform',
                'linux/' + arch,
                '--user',
                'node',
                '-v',
                root + ':/app:ro',
                '-w',
                '/app',
                'node:24-bookworm-slim',
                'node',
                '--test',
                tests + '/server.mjs',
                tests + '/backend.mjs',
            ],
            { stdio: 'inherit' },
        );
    }
} finally {
    await rm(root, { force: true, recursive: true });
}
