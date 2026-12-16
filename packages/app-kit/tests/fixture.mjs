import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function minimalProject(root, manifest) {
    const put = async (name, text) => writeFile(join(root, name), typeof text === 'string' ? text : JSON.stringify(text));
    await mkdir(join(root, 'frontend/src'), { recursive: true });
    await put('dory.manifest.json', manifest);
    await put('dory.config.json', { frontend: { toolchain: 'vite', root: 'frontend' }, development: { data: 'fixtures/data', services: 'fixtures/services' } });
    await put('frontend/index.html', '<script type="module" src="/src/main.ts"></script>');
    await put('frontend/src/main.ts', 'document.title="ready";');
    await put('tsconfig.json', { files: [] });
    await put('vite.config.ts', 'export default {};');
    await put('package.json', { type: 'module' });
    await put('package-lock.json', { lockfileVersion: 3, packages: { '': {} } });
    for (const path of ['frontend', 'tests', 'tests/frontend', 'driver', '.']) {
        await mkdir(join(root, path), { recursive: true });
        const file = path === 'frontend' ? 'src/main.ts' : 'test.ts';
        if (path !== 'frontend') await put(path + '/' + file, 'export {};');
        await put(path === '.' ? 'tsconfig.tooling.json' : path + '/tsconfig.json', {
            compilerOptions: { target: 'ES2022', strict: true, types: [], skipLibCheck: true },
            files: [file],
        });
    }
}
