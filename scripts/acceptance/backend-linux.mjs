import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = await mkdtemp(join(tmpdir(), 'dory-runtime-'));
try {
    await build({ entryPoints: ['packages/app-host/tests/backend-probe.mjs'], bundle: true, platform: 'node', format: 'cjs', outfile: join(root, 'probe.cjs') });
    for (const arch of ['arm64', 'amd64']) {
        execFileSync(
            'docker',
            [
                'run',
                '--platform',
                'linux/' + arch,
                '--network',
                'none',
                '--rm',
                '--user',
                'node',
                '-v',
                root + ':/probe:ro',
                'node:24-bookworm-slim',
                'node',
                '-e',
                "require('/probe/probe.cjs').probe().then(console.log)",
            ],
            { stdio: 'inherit' },
        );
    }
} finally {
    await rm(root, { recursive: true, force: true });
}
