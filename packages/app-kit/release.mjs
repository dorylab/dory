import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { bundleDriver } from './src/driver-bundle.mjs';
import { build as viteBuild } from 'vite';
import { canOpenView, catalogSchema, manifestSchema } from '@getdory/app-protocol';

import { driverInstallSpec } from './src/native-bindings.mjs';
import { archive, validateIcon } from './src/archive.mjs';
import { compileBackend } from './src/backend.mjs';
import { checkProject, explorerEntry } from './src/project.mjs';
import { appViteConfig, frontendPublicFiles } from './src/vite.mjs';
import { launchDriver } from './src/driver.mjs';
import { issue } from './src/i18n.mjs';

const builtins = new Set([
    'clickhouse',
    'cloudflare-d1',
    'doris',
    'duckdb',
    'mariadb',
    'mysql',
    'neon',
    'oracle',
    'postgres',
    'sqlite',
    'snowflake',
    'starrocks',
    'supabase',
    'sqlserver',
]);
const json = value => JSON.stringify(value, null, 4) + '\n';
const paths = manifest => [...new Set([manifest.ui.entry, ...manifest.workspace.views.flatMap(view => ('path' in view ? [view.path] : []))])];
const webPrefix = manifest => '/dory-app/' + manifest.id + '/' + manifest.version;
const driverTs = 'driver/src/index.ts';

async function regularFile(path) {
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.nlink !== 1 || (await realpath(path)) !== path) throw issue('INVALID_FILE', path);
    return info;
}

async function verifyDriver(root, driver) {
    const handle = launchDriver(root, driver, root, () => {});
    try {
        const features = await handle.request('hello');
        for (const group of ['capabilities', 'methods']) {
            const missing = driver[group].filter(name => !features[group].includes(name));
            if (missing.length) throw issue('DRIVER_FEATURES', group + ' · ' + missing.join(', '));
        }
    } finally {
        handle.close();
    }
}

async function checkedProject({ root, manifest, version }) {
    const app = manifestSchema.parse({ ...manifest, version: version ?? manifest.version });
    if (Buffer.byteLength(json(app)) > 65536) throw issue('MANIFEST_SIZE');
    if (existsSync(join(root, 'assets/icon.png'))) {
        const icon = join(root, 'assets/icon.png');
        if ((await regularFile(icon)).size > 32768) throw issue('INVALID_ICON');
        validateIcon(await readFile(icon));
    }
    if (app.type === 'datasource') {
        const driver = app.driver;
        if (builtins.has(driver.id.toLowerCase())) throw issue('RESERVED_DRIVER');
        for (const view of app.workspace.views) {
            if (!canOpenView(view, driver, true)) throw issue('MISSING_CAPABILITIES', view.id);
        }
        for (const file of [driverTs, 'driver/package.json', 'driver/package-lock.json']) await regularFile(join(root, file));
    }
    const backend = await compileBackend(root, app);
    const { config } = await checkProject(root, app, backend);
    const frontend = Boolean(config.frontend);
    if (frontend) {
        for (const page of paths(app)) await regularFile(join(root, 'frontend', page, 'index.html'));
    }
    if (app.type === 'datasource') await verifyDriver(root, app.driver);
    return { app, backend, frontend };
}

export async function check(options) {
    return (await checkedProject(options)).app;
}

async function stageFrontend(root, manifest, dest, web) {
    const prefix = web ? webPrefix(manifest) : '';
    const pages = paths(manifest);
    const output = join(dest, manifest.ui.root);
    const config = await appViteConfig(root, 'build');
    const result = await viteBuild({
        ...config,
        base: prefix + '/',
        build: {
            ...config.build,
            write: false,
            sourcemap: false,
            rolldownOptions: { ...config.build?.rolldownOptions, input: pages.map(page => join(root, 'frontend', page, 'index.html')) },
        },
    });
    async function emit(name, bytes) {
        const file = resolve(output, name);
        if (!file.startsWith(output + sep) || /\.(?:map|tsx?|jsx)$/i.test(file)) throw issue('INVALID_OUTPUT', name);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, bytes, { flag: 'wx' });
    }
    for (const asset of result.output) await emit(asset.fileName, asset.type === 'chunk' ? asset.code : asset.source);
    for (const [name, b64] of Object.entries(await frontendPublicFiles(root))) await emit(name.slice(1), Buffer.from(b64, 'base64'));
    for (const page of pages) {
        const html = join(output, page, 'index.html');
        await regularFile(html);
        for (const [, url] of (await readFile(html, 'utf8')).matchAll(/\b(?:src|href)=["'](\/(?:assets|dory-app)\/[^"']+)["']/g)) {
            if (web ? !url.startsWith(prefix + '/') : url.startsWith('/dory-app/')) throw issue('ASSET_PATH', page);
        }
    }
}

async function stageDriver(root, driver, dest, identity) {
    const out = join(dest, 'driver');
    const pkg = join(root, 'driver/package.json');
    if (existsSync(pkg)) {
        const source = JSON.parse(await readFile(pkg, 'utf8'));
        if (source.dory?.nativeBindings || Object.keys({ ...source.dependencies, ...source.optionalDependencies }).length) {
            await mkdir(out, { recursive: true });
            const lock = join(root, 'driver/package-lock.json');
            await regularFile(lock);
            const install = driverInstallSpec(source, JSON.parse(await readFile(lock, 'utf8')));
            await writeFile(join(out, 'package.json'), json(install.pkg));
            await writeFile(join(out, 'package-lock.json'), json(install.lock));
            // Installation happens only during the trusted developer build.
            execFileSync('npm', ['ci', '--omit=dev', ...install.flags, '--ignore-scripts', '--no-bin-links', '--prefer-offline', '--no-audit', '--no-fund'], {
                cwd: out,
                stdio: ['ignore', 'ignore', 'inherit'],
            });
            await rm(join(out, 'package-lock.json'));
            await rm(join(out, 'package.json'));
            const modules = join(out, 'node_modules');
            for (const dirent of await readdir(modules, { recursive: true, withFileTypes: true })) {
                const file = join(dirent.parentPath, dirent.name);
                if (dirent.isSymbolicLink()) throw issue('UNSAFE_LINK', dirent.name);
                if (!dirent.isFile()) continue;
                if (/\.(?:[mc]?tsx?|jsx|map|tsbuildinfo)$/.test(file)) {
                    await rm(file);
                    continue;
                }
                if (!file.endsWith('.node')) continue;
                const stat = await regularFile(file);
                if (process.platform === 'linux' && stat.size > 384 * 1024 * 1024) execFileSync('strip', ['--strip-unneeded', file]);
                if (identity && process.platform === 'darwin') {
                    execFileSync('/usr/bin/codesign', ['--force', '--timestamp', '--options', 'runtime', '--sign', identity, file]);
                    execFileSync('/usr/bin/codesign', ['--verify', '--strict', file]);
                }
            }
        }
    }

    await bundleDriver(join(root, driverTs), join(dest, driver.entry));
    await verifyDriver(dest, driver);
}

async function stage(root, app, dest, web, backend, frontend, identity) {
    if (identity !== undefined && (!identity.trim() || web || app.type !== 'datasource' || process.platform !== 'darwin')) throw issue('INVALID_ARGUMENTS');
    if (frontend) await stageFrontend(root, app, dest, web);
    else {
        const output = join(dest, app.ui.root);
        await mkdir(output, { recursive: true });
        await writeFile(join(output, 'index.html'), explorerEntry, { flag: 'wx' });
    }
    if (backend) {
        await mkdir(join(dest, 'backend'));
        await writeFile(join(dest, app.backend.entry), backend.files.get(backend.entry));
        await writeFile(join(dest, app.backend.contract), JSON.stringify(backend.contract));
    }
    if (app.type === 'datasource') await stageDriver(root, app.driver, dest, identity);
    await writeFile(join(dest, 'dory.manifest.json'), json(app));
    await mkdir(join(dest, 'assets'));
    await writeFile(join(dest, 'assets/dory-target.json'), json({ platform: web ? 'linux' : 'darwin', arch: app.type === 'datasource' ? process.arch : 'any' }));
    if (existsSync(join(root, 'assets/icon.png'))) {
        await copyFile(join(root, 'assets/icon.png'), join(dest, 'assets/icon.png'));
    }
}

function targets(app, target, packaging) {
    if (target && !['all', 'desktop', 'web'].includes(target)) throw issue('INVALID_TARGET');
    if (app.type === 'connection') {
        if (target === 'all' && !packaging) throw issue('INVALID_TARGET');
        return target === 'web' ? ['linux'] : target === 'desktop' || !packaging ? ['darwin'] : ['darwin', 'linux'];
    }
    if (
        !['darwin-arm64', 'linux-x64', 'linux-arm64'].includes(process.platform + '-' + process.arch) ||
        (target && target !== 'all' && (target === 'web') !== (process.platform === 'linux'))
    ) {
        throw issue('UNSUPPORTED_RUNNER');
    }
    return [process.platform];
}

async function staging(run) {
    const temp = await realpath(await mkdtemp(join(tmpdir(), 'dory-app-')));
    try {
        return await run(temp);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
}

// Prepare outputs privately. Replace files via rename so existing symlinks are never followed.
async function outputFile(directory, name, data) {
    await mkdir(directory, { recursive: true });
    const tmp = await mkdtemp(join(directory, '.dory-'));
    try {
        const file = join(tmp, name);
        if (typeof data === 'string') await writeFile(file, data);
        else await copyFile(data.file, file);
        await rename(file, join(directory, name));
    } finally {
        await rm(tmp, { recursive: true, force: true });
    }
}

export async function build(options) {
    const { root, target } = options;
    const { app, backend, frontend } = await checkedProject(options);
    const [platform] = targets(app, target, false);
    await staging(async dest => {
        await stage(root, app, dest, platform === 'linux', backend, frontend, options.identity);
        const parent = join(root, '.dory');
        if ((await realpath(parent)) !== parent) throw issue('UNSAFE_LINK', parent);
        const dir = join(parent, 'build');
        const next = await mkdtemp(join(parent, 'build-'));
        try {
            await cp(dest, next, { recursive: true });
            await rm(dir, { recursive: true, force: true });
            await rename(next, dir);
        } finally {
            await rm(next, { recursive: true, force: true });
        }
    });
    return { outputs: ['.dory/build'] };
}

export async function pack(options) {
    const { root, output = 'dist', target } = options;
    const { app, backend, frontend } = await checkedProject(options);
    {
        const lock = existsSync(join(root, 'package-lock.json')) ? 'package-lock.json' : undefined;
        if (!lock) throw issue('LOCKFILE_MISSING');
        await regularFile(join(root, lock));
        if (lock === 'package-lock.json') {
            const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
            const pinned = JSON.parse(await readFile(join(root, lock), 'utf8')).packages?.[''];
            for (const group of ['dependencies', 'devDependencies']) {
                if (Object.entries(pkg[group] ?? {}).some(([name, version]) => pinned?.[group]?.[name] !== version)) throw issue('LOCKFILE_MISSING');
            }
        }
    }
    const stages = targets(app, target, true);
    const out = resolve(root, output);
    const entries = [];
    const checksums = {};
    await staging(async temp => {
        const artifacts = [];
        for (const platform of stages) {
            const src = join(temp, platform);
            await stage(root, app, src, platform === 'linux', backend, frontend, options.identity);
            const file = src + '.doryapp';
            const digests = await archive(src, file);
            const { type, name, id, version, publisher, apiVersion } = app;
            const arches = type === 'datasource' ? [process.arch] : platform === 'linux' ? ['x64', 'arm64'] : ['arm64'];
            for (const arch of arches) {
                const filename = [id, version, platform, arch].join('-') + '.doryapp';
                entries.push({
                    type,
                    name,
                    id,
                    version,
                    publisher,
                    apiVersion,
                    ...(app.minHostVersion ? { minHostVersion: app.minHostVersion } : {}),
                    platform,
                    arch,
                    description: '',
                    changelog: '',
                    url: 'https://example.invalid/' + filename,
                    ...digests,
                    ...(backend ? { backend: app.backend, contractSha256: createHash('sha256').update(JSON.stringify(backend.contract)).digest('hex') } : {}),
                    ...(type === 'connection'
                        ? { permissions: app.permissions, target: app.target }
                        : {
                              driverId: app.driver.id,
                              driverName: app.driver.name,
                              capabilities: app.driver.capabilities,
                              methods: app.driver.methods,
                          }),
                });
                artifacts.push({ filename, file });
                checksums[filename] = digests.sha256;
            }
        }
        const catalog = catalogSchema.parse({ schemaVersion: 2, revision: 1, apps: entries });
        for (const artifact of artifacts) await outputFile(out, artifact.filename, artifact);
        await outputFile(out, 'checksums.json', json(checksums));
        await outputFile(out, 'catalog-entry.json', json(catalog));
    });
    return { output: out, checksums };
}
