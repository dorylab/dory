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
        for (const file of ['src/App.tsx', 'src/main.tsx', 'assets/icon.png', '.gitignore', 'README.md', 'README.zh.md', 'README.ja.md', 'README.es.md', 'AGENTS.md', 'CLAUDE.md'])
            assert.ok(files.includes(file), file);
        assert.equal((await readFile(join(root, 'CLAUDE.md'), 'utf8')).trim(), '@AGENTS.md');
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

test('four-language scaffolding and machine output need no interactive input', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-create-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const messages = new Set();
    for (const tag of ['en-GB', 'zh-CN', 'ja_JP.UTF-8', 'es-MX']) {
        const locale = tag.slice(0, 2);
        const result = JSON.parse(generate(cwd, locale, '--locale', tag, '--json'));
        assert.equal(result.schemaVersion, 1);
        assert.equal(result.command, 'create');
        assert.equal(result.event, 'result');
        assert.equal(result.data.locale, locale);
        assert.equal(result.data.installed, false);
        const project = await json(join(cwd, locale, 'package.json'));
        assert.equal(project.scripts.docs, 'dory-app docs');
        assert.equal(project.scripts.typecheck, 'tsc --noEmit');
        const [view] = (await json(join(cwd, locale, 'dory.manifest.json'))).workspace.views;
        assert.deepEqual(Object.keys(view.titleI18n), ['zh', 'ja', 'es']);
        assert.throws(
            () => generate(cwd, locale, '--locale', tag, '--json'),
            error => {
                const event = JSON.parse(error.stdout);
                assert.equal(event.event, 'error');
                assert.equal(event.error.code, 'DIRECTORY_EXISTS');
                assert.equal(event.data.locale, locale);
                messages.add(event.error.message);
                return true;
            },
        );
    }
    assert.equal(messages.size, 4);
    assert.throws(
        () => generate(cwd, '--locale', 'invalid', '--json'),
        error => JSON.parse(error.stdout).error.code === 'INVALID_LOCALE',
    );
});

test('every backend template ships contract tests and scopes method permissions to its own page', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-create-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const template of ['blank', 'blank-datasource', 'event-explorer', 'local-notes']) {
        generate(cwd, template, '--template', template, '--backend');
        const root = join(cwd, template);
        const manifest = manifestSchema.parse(await json(join(root, 'dory.manifest.json')));
        for (const method of Object.values(manifest.backend.methods)) assert.deepEqual(method.views, [manifest.workspace.defaultView]);
        const pkg = await json(join(root, 'package.json'));
        assert.ok(pkg.dependencies['@getdory/app-backend']);
        const files = await readdir(root, { recursive: true });
        for (const file of ['shared/contract.ts', 'backend/index.ts', 'tests/backend.test.ts', 'src/App.tsx']) assert.ok(files.includes(file));
    }
});
