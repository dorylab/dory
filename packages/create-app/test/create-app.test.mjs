import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { manifestSchema } from '@getdory/app-protocol';

const cli = fileURLToPath(new URL('../index.mjs', import.meta.url));
const generate = (cwd, ...args) => execFileSync(process.execPath, [cli, '--yes', '--no-install', ...args], { cwd, stdio: 'pipe' });
const json = async path => JSON.parse(await readFile(path, 'utf8'));

test('every starter creates an independent project with a valid manifest', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-create-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const template of ['event-explorer', 'local-notes', 'blank', 'blank-datasource']) {
        generate(cwd, template, '--template', template);
        const root = join(cwd, template);
        const app = manifestSchema.parse(await json(join(root, 'dory.manifest.json')));
        assert.equal(app.id, 'local.' + template);
        const datasource = template === 'local-notes' || template === 'blank-datasource';
        assert.equal(app.type, datasource ? 'datasource' : 'connection');
        const pkg = await json(join(root, 'package.json'));
        for (const command of ['dev', 'preview', 'build', 'package', 'check', 'doctor']) assert.equal(pkg.scripts[command], 'dory-app ' + command);
        assert.doesNotMatch(JSON.stringify(pkg), /workspace:|file:|@dory\//);
        const files = await readdir(root, { recursive: true });
        for (const file of ['src/App.tsx', 'src/main.tsx', 'assets/icon.png', '.gitignore', 'README.md', 'AGENTS.md']) assert.ok(files.includes(file), file);
        assert.equal(files.includes('driver/index.ts'), datasource);
        if (datasource) {
            assert.equal((await json(join(root, 'fixtures/notes.json'))).length, 123);
            assert.ok(files.includes('.github/workflows/build.yml'));
        }
    }
});

test('fails before overwriting existing files or accepting invalid input', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-create-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    assert.throws(() => generate(cwd, 'bad name'), /directory name/);
    assert.throws(() => generate(cwd, 'unknown', '--template', 'invalid'), /Unknown template/);
    assert.deepEqual(await readdir(cwd), []);
    generate(cwd);
    assert.throws(() => generate(cwd), /already exists/);
    assert.equal((await json(join(cwd, 'my-first-app/dory.manifest.json'))).workspace.defaultView, 'events');
});
