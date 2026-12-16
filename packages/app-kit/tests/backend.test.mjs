import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { x } from 'tar';

import { addBackend } from '../src/add.mjs';
import { checkFrontend, compileBackend } from '../src/backend.mjs';
import { pack } from '../release.mjs';

const kit = fileURLToPath(new URL('../', import.meta.url));
const json = async file => JSON.parse(await readFile(file, 'utf8'));

test('add backend preserves frontend code, checks the isolated contract and packages only compiled private files', async t => {
    const dir = await mkdtemp(join(kit, '.backend-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, 'sample');
    execFileSync(process.execPath, [join(kit, '../create-app/index.mjs'), root, '--template', 'blank', '--no-install', '--yes']);
    for (const name of ['app-sdk', 'app-ui', 'app-backend', 'app-protocol']) {
        const dest = join(root, 'node_modules/@getdory', name);
        await mkdir(dest, { recursive: true });
        for (const file of ['package.json', 'dist', ...(name === 'app-ui' ? ['styles.css'] : [])]) await cp(join(kit, '..', name, file), join(dest, file), { recursive: true });
    }
    const entry = join(root, 'src/App.tsx');
    const before = await readFile(entry, 'utf8');
    await addBackend(root, true);
    assert.equal(await readFile(entry, 'utf8'), before);
    await assert.rejects(addBackend(root, true), { code: 'BACKEND_EXISTS' });
    const manifest = await json(join(root, 'dory.manifest.json'));
    const dependencies = await json(join(root, 'package.json'));
    await writeFile(join(root, 'package-lock.json'), JSON.stringify({ packages: { '': dependencies } }));
    const result = await pack({ root, manifest, target: 'desktop' });
    const [entryMeta] = (await json(join(result.output, 'catalog-entry.json'))).apps;
    assert.deepEqual(entryMeta.backend, manifest.backend);
    const files = [];
    await x({ cwd: dir, file: join(result.output, Object.keys(result.checksums)[0]), onReadEntry: entry => files.push(entry.path) });
    assert.ok(files.includes('backend/index.js'));
    assert.ok(files.includes('backend/contract.json'));
    assert.ok(!files.some(file => file.startsWith('shared/') || file.includes('.ts') || file.startsWith('fixtures/')));
    assert.ok((await json(join(dir, 'backend/contract.json'))).echo);
    const handler = join(root, 'backend/index.ts');
    await writeFile(handler, "import 'node:fs';");
    await assert.rejects(compileBackend(root, manifest), { code: 'BACKEND_BUILD_FAILED' });
    await writeFile(handler, 'export default {handlers:{}};');
    await assert.rejects(compileBackend(root, manifest), { code: 'BACKEND_BUILD_FAILED' });
    await writeFile(entry, "import dangerous from '../backend/index';");
    await assert.rejects(checkFrontend(root, false), { code: 'PRIVATE_IMPORT' });
});
