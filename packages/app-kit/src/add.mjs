import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { manifestSchema } from '@getdory/app-protocol';
import { issue } from './i18n.mjs';

const handler = `import { defineBackend } from '@getdory/app-backend';
import { contract } from '../shared/contract';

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

// Additive operation. Do not replace an existing implementation or alter
// project TypeScript settings, UI, driver, or existing script definitions.
export async function addBackend(root, noInstall) {
    const path = name => join(root, name);
    const read = async name => {
        const file = path(name);
        if ((await realpath(file)) !== file || !(await lstat(file)).isFile()) throw issue('UNSAFE_LINK', name);
        return JSON.parse(await readFile(file, 'utf8'));
    };
    const manifest = await read('dory.manifest.json');
    manifestSchema.parse(manifest);
    const pkg = await read('package.json');
    if (manifest.backend) throw issue('BACKEND_EXISTS');
    const page = manifest.workspace.views.find(v => v.path && v.id === manifest.workspace.defaultView) ?? manifest.workspace.views.find(v => v.path);
    if (!page) throw issue('INVALID_MANIFEST');
    manifest.backend = {
        runtime: 'javascript',
        entry: 'backend/index.js',
        contract: 'backend/contract.json',
        methods: { echo: { views: [page.id], permissions: [] } },
    };
    manifestSchema.parse(manifest);
    pkg.dependencies ??= {};
    for (const [name, version] of Object.entries({ '@getdory/app-backend': '0.1.0', zod: '^4.6.7' })) {
        if (!pkg.dependencies[name] && !pkg.devDependencies?.[name]) pkg.dependencies[name] = version;
    }
    const sources = { 'shared/contract.ts': contract, 'backend/index.ts': handler };
    const created = [];
    const temporary = [];
    try {
        for (const name of ['shared', 'backend']) {
            await mkdir(path(name), { recursive: true });
            if ((await realpath(path(name))) !== path(name)) throw issue('UNSAFE_LINK', name);
        }
        for (const [name, code] of Object.entries(sources)) {
            await writeFile(path(name), code, { flag: 'wx' });
            created.push(path(name));
        }
        for (const [name, data] of [
            ['package.json', pkg],
            ['dory.manifest.json', manifest],
        ]) {
            const file = path('.dory-' + randomUUID());
            await writeFile(file, JSON.stringify(data, null, 4) + '\n', { flag: 'wx' });
            temporary.push([file, path(name)]);
        }
        for (const [file, dest] of temporary) await rename(file, dest);
    } catch (error) {
        for (const [file] of temporary) await rm(file, { force: true });
        for (const file of created) await rm(file, { force: true });
        if (error.code === 'EEXIST') throw issue('BACKEND_EXISTS');
        throw error;
    }
    if (!noInstall) {
        try {
            await promisify(execFile)(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root });
        } catch {
            throw issue('INSTALL_FAILED');
        }
    }
    return { methods: ['echo'], files: Object.keys(sources), installed: !noInstall };
}
