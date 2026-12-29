import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { projectConfigSchema, resolveProjectManifest } from '@getdory/app-protocol';
import { issue } from './i18n.mjs';

const handler = `import { defineBackend } from '@getdory/app-backend';
import { contract } from '../../shared/contract';

export default defineBackend(contract, {
    async echo(ctx, { message }) {
        return { message, connection: ctx.connection.name };
    },
});
`;
const contract = `import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

export const contract = defineContract({
    echo: procedure({
        input: z.object({ message: z.string().max(1000) }),
        output: z.object({ message: z.string(), connection: z.string() }),
    }),
});
`;

// Reserve new sources exclusively, then replace the validated configuration
// files together. Never follow a project symlink or overwrite a user handler.
export async function addBackend(root, noInstall, language) {
    if (language !== 'typescript') throw issue('UNSUPPORTED_BACKEND_LANGUAGE');
    const path = name => join(root, name);
    const originals = new Map();
    const read = async name => {
        const file = path(name);
        if ((await realpath(file)) !== file || !(await lstat(file)).isFile()) throw issue('UNSAFE_LINK', name);
        const source = await readFile(file, 'utf8');
        originals.set(file, source);
        return JSON.parse(source);
    };
    const manifest = await read('dory.manifest.json');
    const config = await read('dory.config.json');
    if (!config.frontend) throw issue('INVALID_PROJECT');
    const project = await read('tsconfig.json');
    const pkg = await read('package.json');
    if (manifest.backend || config.backend || project.references?.some(({ path }) => /^(?:\.\/)?(?:backend|shared)(?:\/|$)/.test(path))) {
        throw issue('BACKEND_EXISTS');
    }
    const { workspace } = resolveProjectManifest(manifest);
    config.backend = { language, entry: 'backend/src/index.ts', contract: 'shared/contract.ts' };
    manifest.backend = { methods: { echo: { views: [workspace.defaultView], permissions: [] } } };
    resolveProjectManifest(manifest);
    projectConfigSchema.parse(config);
    if (!Array.isArray(project.references)) throw issue('INVALID_MANIFEST', 'tsconfig.json');
    project.references.push({ path: 'backend' }, { path: 'shared' });
    pkg.dependencies ??= {};
    for (const [name, version] of Object.entries({ '@getdory/app-backend': '1.2.0', zod: '^4.6.7' })) {
        const pinned = pkg.dependencies[name] ?? pkg.devDependencies?.[name];
        if (pinned && pinned !== version) throw issue('BACKEND_EXISTS', name);
        if (!pinned) pkg.dependencies[name] = version;
    }

    const json = value => JSON.stringify(value, null, 4) + '\n';
    const target = include =>
        json({
            extends: '../tsconfig.base.json',
            compilerOptions: { lib: ['ES2022'], types: [] },
            include: [include],
        });
    const sources = {
        'shared/contract.ts': contract,
        'shared/tsconfig.json': target('*.ts'),
        'backend/src/index.ts': handler,
        'backend/tsconfig.json': target('src'),
    };
    const created = [];
    const dirs = [];
    const temporary = [];
    const replaced = [];
    try {
        for (const name of ['shared', 'backend', 'backend/src']) {
            try {
                await mkdir(path(name));
                dirs.push(path(name));
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
            }
            if (!(await lstat(path(name))).isDirectory() || (await realpath(path(name))) !== path(name)) throw issue('UNSAFE_LINK', name);
        }
        for (const [name, code] of Object.entries(sources)) {
            await writeFile(path(name), code, { flag: 'wx' });
            created.push(path(name));
        }
        for (const [name, data] of [
            ['package.json', pkg],
            ['tsconfig.json', project],
            ['dory.config.json', config],
            ['dory.manifest.json', manifest],
        ]) {
            const file = path('.dory-' + randomUUID());
            await writeFile(file, json(data), { flag: 'wx' });
            temporary.push([file, path(name)]);
        }
        for (const [file, dest] of temporary) {
            if ((await readFile(dest, 'utf8')) !== originals.get(dest)) throw issue('BACKEND_EXISTS');
            await rename(file, dest);
            replaced.push(dest);
        }
    } catch (error) {
        for (const dest of replaced) await writeFile(dest, originals.get(dest));
        for (const [file] of temporary) await rm(file, { force: true });
        for (const file of created) await rm(file, { force: true });
        for (const dir of dirs.reverse()) await rmdir(dir);
        if (error.code === 'EEXIST') throw issue('BACKEND_EXISTS');
        throw error;
    }
    if (!noInstall) {
        const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        try {
            await promisify(execFile)(npm, ['install', '--no-audit', '--no-fund'], { cwd: root });
        } catch {
            throw issue('INSTALL_FAILED');
        }
        await promisify(execFile)(npm, ['run', 'generate'], { cwd: root });
    }
    return { methods: ['echo'], files: Object.keys(sources), installed: !noInstall, toolchain: language };
}
