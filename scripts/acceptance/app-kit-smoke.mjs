// Run from the repository root with node --import tsx. The projects, npm cache
// and package registry live outside the checkout. Only @getdory is redirected.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractArchive, verifyManifest } from '@dory/app-host/manager/archive';
import { packKit } from '../pack-app-kit.mjs';
import { testExplorerHost, testExplorerPreview } from './app-kit-explorer.mjs';
import { servePackages } from './app-registry.mjs';

const execute = promisify(execFile);
const drivers = ['remote-driver', 'directory-driver'];
const repo = fileURLToPath(new URL('../../', import.meta.url));

async function run(cwd, env, command, ...args) {
    try {
        const { stdout } = await execute(command, args, { cwd, env, timeout: command === 'npx' ? 600000 : 180000 });
        console.log(stdout.trim());
    } catch (error) {
        console.error(error.stdout, error.stderr);
        throw error;
    }
}

async function verify(project, dir) {
    const dist = path.join(project, 'dist');
    const { apps } = JSON.parse(await readFile(path.join(dist, 'catalog-entry.json'), 'utf8'));
    assert.equal(apps.length, apps[0].type === 'connection' ? 3 : 1);
    for (const entry of apps) {
        const archive = path.join(dist, path.basename(entry.url));
        const data = await readFile(archive);
        assert.equal(data.length, entry.size);
        assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256);
        const extracted = await mkdtemp(path.join(dir, 'extract-'));
        await extractArchive(archive, extracted, new AbortController().signal);
        const { manifest } = await verifyManifest(extracted, entry);
        const template = path.basename(project);
        assert.equal(manifest.apiVersion, template === 'remote-driver' ? 2 : 1);
        const html = await readFile(path.join(extracted, manifest.ui.root, 'index.html'), 'utf8');
        if (drivers.includes(template)) {
            assert.doesNotMatch(html, /<script|<link/i);
            assert.equal(manifest.minHostVersion, '0.44.0');
            assert.deepEqual(manifest.workspace.views, [{ id: 'explorer', builtin: 'dory.explorer' }]);
            await testExplorerHost(project, data, manifest, dir);
        } else if (entry.platform === 'linux') assert(html.includes('/dory-app/' + manifest.id + '/' + manifest.version + '/'));
        assert.doesNotMatch(html, /dory-refresh|localhost|127\.0\.0\.1/);
    }
}

export async function setupProjects(base, templates, check = true) {
    const kit = process.env.KIT_CANDIDATE || base;
    if (!process.env.KIT_CANDIDATE) await packKit(base);
    const server = await servePackages(kit);
    try {
        const npmrc = path.join(base, 'npmrc');
        await writeFile(npmrc, server.npmrc + '\n');
        const env = {
            ...process.env,
            npm_config_userconfig: npmrc,
            npm_config_cache: process.env.KIT_QA_CACHE ?? path.join(base, 'cache'),
            npm_config_fund: 'false',
            npm_config_audit: 'false',
        };
        if (check && templates.some(name => drivers.includes(name))) await run(repo, env, process.execPath, 'packages/app-host/build.mjs');
        for (const name of templates) {
            const start = Date.now();
            const explorer = drivers.includes(name);
            await run(
                base,
                env,
                'npx',
                '--yes',
                '@getdory/create-app@latest',
                name,
                '--template',
                name,
                ...(process.env.KIT_BACKEND && !explorer ? ['--backend', 'typescript'] : []),
                '--yes',
            );
            const project = path.join(base, name);
            const lock = await readFile(path.join(project, 'package-lock.json'), 'utf8');
            assert.doesNotMatch(lock, /workspace:|file:|"link": true|@dory\//);
            console.log('Installed ' + name + ' in ' + Math.round((Date.now() - start) / 1000) + 's');
            if (!check) continue;
            const checks = ['doctor', 'typecheck', 'lint', 'format:check', 'test', 'check'];
            if (process.env.KIT_E2E === '1' && !explorer) checks.push('test:e2e');
            for (const script of [...checks, 'build', 'package']) await run(project, env, 'npm', 'run', script);
            await verify(project, base);
            if (process.env.KIT_E2E === '1' && explorer) await testExplorerPreview(project, env);
        }
        if (check && drivers.every(name => templates.includes(name))) {
            await run(
                path.join(repo, 'apps/web'),
                { ...env, DORY_EXPLORER_TEST_PROJECTS: base },
                process.execPath,
                '--import',
                'tsx',
                '--test',
                'scripts/tests/work-studio.live.test.ts',
            );
        }
    } finally {
        server.close();
    }
}

if (import.meta.main) {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), 'dory-kit-smoke-')));
    try {
        await setupProjects(base, ['event-explorer', 'local-notes', 'blank', 'blank-datasource', ...(process.env.KIT_BACKEND ? [] : drivers)]);
    } finally {
        await rm(base, { recursive: true, force: true });
    }
}
