import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { build as viteBuild } from 'vite';
import { canOpenView, catalogSchema, manifestSchema } from '@getdory/app-protocol';

import { archive, validateIcon } from './src/archive.mjs';
import { isNext } from './src/compile.mjs';
import { launchDriver } from './src/driver.mjs';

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
const driverTs = driver => driver.entry.replace(/\.cjs$/, '.ts');

async function regularFile(path) {
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.nlink !== 1 || (await realpath(path)) !== path) throw Error('Expected a non-empty regular file: ' + path);
    return info;
}

async function verifyDriver(root, driver) {
    const handle = launchDriver(root, driver, root, () => {});
    try {
        const features = await handle.request('hello');
        for (const group of ['capabilities', 'methods']) {
            const missing = driver[group].filter(name => !features[group].includes(name));
            if (missing.length) throw Error('Driver handshake missing ' + group + ': ' + missing.join(', '));
        }
    } finally {
        handle.close();
    }
}

export async function check({ root, manifest, version }) {
    const app = manifestSchema.parse({ ...manifest, version: version ?? manifest.version });
    if (Buffer.byteLength(json(app)) > 65536) throw Error('Manifest exceeds the 64 KiB host limit.');
    if (existsSync(join(root, 'assets/icon.png'))) {
        const icon = join(root, 'assets/icon.png');
        if ((await regularFile(icon)).size > 32768) throw Error('App icon exceeds 32 KiB.');
        validateIcon(await readFile(icon));
    }
    if (app.type === 'datasource') {
        const driver = app.driver;
        if (builtins.has(driver.id.toLowerCase())) throw Error('This driver ID is reserved by Dory.');
        for (const view of app.workspace.views) {
            if (!canOpenView(view, driver, true)) throw Error('Missing capabilities for ' + view.id);
        }
        const ts = join(root, driverTs(driver));
        await regularFile(existsSync(ts) ? ts : join(root, driver.entry));
        await verifyDriver(root, driver);
    }
    if (isNext(root)) {
        execFileSync('npm', ['--prefix', 'frontend', 'run', 'typecheck'], { cwd: root, stdio: 'inherit' });
    } else {
        for (const page of paths(app)) await regularFile(join(root, page, 'index.html'));
        execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('typescript/bin/tsc')), '--noEmit', '-p', 'tsconfig.json'], { cwd: root, stdio: 'inherit' });
    }
    console.log('✓ Manifest, workspace and types' + (app.type === 'datasource' ? ', driver handshake' : ''));
    return app;
}

async function stageFrontend(root, manifest, dest, web) {
    const prefix = web ? webPrefix(manifest) : '';
    const pages = paths(manifest);
    const output = join(dest, manifest.ui.root);
    if (isNext(root)) {
        execFileSync('npm', ['--prefix', 'frontend', 'run', 'build'], {
            cwd: root,
            stdio: 'inherit',
            env: { ...process.env, DORY_APP_BASE_PATH: prefix, NEXT_TELEMETRY_DISABLED: '1' },
        });
        const exported = join(root, manifest.ui.root);
        if ((await realpath(exported)) !== exported) throw Error('Invalid Next static export directory.');
        await cp(exported, output, {
            recursive: true,
            filter: async file => {
                const info = await lstat(file);
                if (!info.isFile() && !info.isDirectory()) throw Error('Unexpected link or non-regular file: ' + file);
                return !basename(file).startsWith('.') && !file.endsWith('.map');
            },
        });
    } else {
        const result = await viteBuild({
            root,
            base: prefix + '/',
            publicDir: false,
            logLevel: 'warn',
            build: {
                write: false,
                sourcemap: false,
                rolldownOptions: { input: pages.map(page => join(root, page, 'index.html')) },
            },
        });
        for (const asset of result.output) {
            const file = resolve(output, asset.fileName);
            if (!file.startsWith(output + sep)) throw Error('Invalid Vite output: ' + asset.fileName);
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, asset.type === 'chunk' ? asset.code : asset.source, { flag: 'wx' });
        }
    }
    for (const page of pages) {
        const html = join(output, page, 'index.html');
        await regularFile(html);
        for (const [, url] of (await readFile(html, 'utf8')).matchAll(/\b(?:src|href)=["'](\/(?:assets|_next|dory-app)\/[^"']+)["']/g)) {
            if (web ? !url.startsWith(prefix + '/') : url.startsWith('/dory-app/')) throw Error('Incorrect asset base for ' + page + '. Check DORY_APP_BASE_PATH.');
        }
    }
}

async function stageDriver(root, driver, dest) {
    const out = join(dest, 'driver');
    const pkg = join(root, 'driver/package.json');
    if (existsSync(pkg)) {
        const { dependencies, optionalDependencies } = JSON.parse(await readFile(pkg, 'utf8'));
        if (Object.keys({ ...dependencies, ...optionalDependencies }).length) {
            await mkdir(out, { recursive: true });
            for (const name of ['package.json', 'package-lock.json']) {
                const file = join(root, 'driver', name);
                await regularFile(file);
                await copyFile(file, join(out, name));
            }
            // Install only dependencies locked for this runner. Never copy the developer's node_modules.
            execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund'], { cwd: out, stdio: 'inherit' });
            await rm(join(out, 'package-lock.json'));
        }
    }
    const ts = join(root, driverTs(driver));
    await bundle({
        entryPoints: [existsSync(ts) ? ts : join(root, driver.entry)],
        outfile: join(dest, driver.entry),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node24',
        packages: 'external',
    });
    await verifyDriver(dest, driver);
}

async function stage(root, app, dest, web) {
    await stageFrontend(root, app, dest, web);
    if (app.type === 'datasource') await stageDriver(root, app.driver, dest);
    await writeFile(join(dest, 'dory.manifest.json'), json(app));
    if (existsSync(join(root, 'assets/icon.png'))) {
        await mkdir(join(dest, 'assets'));
        await copyFile(join(root, 'assets/icon.png'), join(dest, 'assets/icon.png'));
    }
}

function targets(app, target, packaging) {
    if (target && !['all', 'desktop', 'web'].includes(target)) throw Error('Expected desktop, web or all.');
    if (app.type === 'connection') {
        if (target === 'all' && !packaging) throw Error('Choose desktop or web for build.');
        return target === 'web' ? ['linux'] : target === 'desktop' || !packaging ? ['darwin'] : ['darwin', 'linux'];
    }
    if (
        !['darwin-arm64', 'linux-x64', 'linux-arm64'].includes(process.platform + '-' + process.arch) ||
        (target && target !== 'all' && (target === 'web') !== (process.platform === 'linux'))
    ) {
        throw Error('Build data sources on their target runner (macOS arm64 or Linux x64/arm64).');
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
    const app = await check(options);
    const [platform] = targets(app, target, false);
    await staging(async dest => {
        await stage(root, app, dest, platform === 'linux');
        for (const [source, targetDir] of [[app.ui.root, app.ui.root], ...(app.type === 'datasource' ? [['driver', 'dist/build/driver']] : [])]) {
            if (isNext(root) && source === app.ui.root) continue;
            const dir = join(root, targetDir);
            await mkdir(dir, { recursive: true });
            if ((await realpath(dir)) !== dir) throw Error('Unexpected output link: ' + targetDir);
            await cp(join(dest, source), dir, {
                recursive: true,
                filter: async file => {
                    const target = join(dir, relative(join(dest, source), file));
                    if (existsSync(target) && (await lstat(target)).isSymbolicLink()) throw Error('Unexpected output link: ' + target);
                    return true;
                },
            });
        }
    });
    console.log('✓ Built ' + app.ui.root + (app.type === 'datasource' ? ' and dist/build/driver' : ''));
}

export async function pack(options) {
    const { root, output = 'dist', target } = options;
    const app = await check(options);
    const stages = targets(app, target, true);
    const out = resolve(root, output);
    const entries = [];
    const checksums = {};
    await staging(async temp => {
        const artifacts = [];
        for (const platform of stages) {
            const src = join(temp, platform);
            await stage(root, app, src, platform === 'linux');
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
                    platform,
                    arch,
                    description: '',
                    changelog: '',
                    url: 'https://example.invalid/' + filename,
                    ...digests,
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
        const catalog = catalogSchema.parse({ schemaVersion: 1, revision: 1, apps: entries });
        for (const artifact of artifacts) await outputFile(out, artifact.filename, artifact);
        await outputFile(out, 'checksums.json', json(checksums));
        await outputFile(out, 'catalog-entry.json', json(catalog));
    });
    console.log('✓ Unsigned packages and catalog draft for review in ' + out);
}
