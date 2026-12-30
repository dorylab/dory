import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectConfigSchema, resolveProjectManifest } from '@getdory/app-protocol';

const cli = fileURLToPath(new URL('../index.mjs', import.meta.url));
const generate = (cwd, ...args) => execFileSync(process.execPath, [cli, '--yes', '--no-install', ...args], { cwd, stdio: 'pipe' });
const json = async path => JSON.parse(await readFile(path, 'utf8'));

test('every starter creates an independent project with a valid manifest', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-create-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const template of ['event-explorer', 'local-notes', 'blank', 'blank-datasource']) {
        generate(cwd, template, '--template', template);
        const root = join(cwd, template);
        const app = resolveProjectManifest(await json(join(root, 'dory.manifest.json')));
        const config = projectConfigSchema.parse(await json(join(root, 'dory.config.json')));
        assert.equal(config.backend, undefined);
        assert.equal(app.schemaVersion, 2);
        assert.equal(app.id, 'local.' + template);
        const datasource = template === 'local-notes' || template === 'blank-datasource';
        assert.equal(app.type, datasource ? 'datasource' : 'connection');
        const pkg = await json(join(root, 'package.json'));
        for (const command of ['dev', 'preview', 'build', 'package', 'check', 'doctor']) assert.equal(pkg.scripts[command], 'dory-app ' + command);
        assert.doesNotMatch(JSON.stringify(pkg), /workspace:|file:|@dory\//);
        const files = await readdir(root, { recursive: true });
        for (const file of [
            'frontend/src/App.tsx',
            'frontend/src/main.tsx',
            'assets/icon.png',
            '.gitignore',
            'README.md',
            'README.zh.md',
            'README.ja.md',
            'README.es.md',
            'AGENTS.md',
            'CLAUDE.md',
        ])
            assert.ok(files.includes(file), file);
        assert.equal((await readFile(join(root, 'CLAUDE.md'), 'utf8')).trim(), '@AGENTS.md');
        assert.equal(files.includes('driver/src/index.ts'), datasource);
        assert.equal(files.includes('driver/package-lock.json'), datasource);
        assert.equal(files.includes('backend'), false);
        assert.equal(files.includes('shared'), false);
        const targets = (await json(join(root, 'tsconfig.json'))).references.map(ref => ref.path);
        assert.ok(targets.includes('frontend') && targets.includes('tsconfig.tooling.json'));
        assert.equal(targets.includes('driver'), datasource);
        for (const command of ['typecheck', 'generate', 'lint', 'format', 'format:check', 'test', 'test:ui', 'test:e2e']) assert.ok(pkg.scripts[command], command);
        for (const file of [
            'tests/frontend/App.test.tsx',
            'tests/e2e/preview.spec.ts',
            'frontend/tsconfig.json',
            '.github/workflows/ci.yml',
            'eslint.config.mjs',
            'vitest.config.ts',
            'playwright.config.ts',
            '.prettierrc.json',
        ])
            assert.ok(files.includes(file), file);
        if (datasource) {
            assert.equal((await json(join(root, 'fixtures/data/notes.json'))).length, 123);
            assert.ok(files.includes('.github/workflows/ci.yml'));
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
        assert.equal(project.scripts.typecheck, 'dory-app typecheck');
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
        generate(cwd, template, '--template', template, '--backend', 'typescript');
        const root = join(cwd, template);
        const manifest = resolveProjectManifest(await json(join(root, 'dory.manifest.json')));
        for (const method of Object.values(manifest.backend.methods)) assert.deepEqual(method.views, [manifest.workspace.defaultView]);
        const pkg = await json(join(root, 'package.json'));
        assert.equal(pkg.dependencies['@getdory/app-backend'], '1.2.0');
        const config = projectConfigSchema.parse(await json(join(root, 'dory.config.json')));
        assert.equal(config.backend.language, 'typescript');
        assert.equal((await json(join(root, 'dory.manifest.json'))).backend.runtime, undefined);
        assert.equal(manifest.backend.abiVersion, 1);
        for (const target of ['backend', 'shared']) {
            const options = (await json(join(root, target, 'tsconfig.json'))).compilerOptions;
            assert.deepEqual(options.types, []);
            assert.deepEqual(options.lib, ['ES2022']);
        }
        const ui = await readFile(join(root, 'frontend/src/App.tsx'), 'utf8');
        assert.match(ui, /@dory\/generated/);
        assert.doesNotMatch(ui, /shared\/contract|_output/);
        const files = await readdir(root, { recursive: true });
        for (const file of ['shared/contract.ts', 'backend/src/index.ts', 'tests/backend/runtime.test.ts', 'frontend/src/App.tsx']) assert.ok(files.includes(file));
    }
});

test('unsupported backend languages and the previous boolean option fail before creating files', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-unsupported-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const value of ['python', 'go', 'rust', 'other', undefined]) {
        assert.throws(
            () => generate(cwd, 'sample', '--json', '--backend', ...(value ? [value] : [])),
            error => JSON.parse(error.stdout).error.code === 'UNSUPPORTED_BACKEND_LANGUAGE',
        );
    }
    assert.deepEqual(await readdir(cwd), []);
});

test('the read-only orders starter uses the project name for the app and driver identity', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-orders-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const slug of ['northwind', 'acme']) {
        generate(cwd, slug, '--template', 'orders-example');
        const root = join(cwd, slug);
        const app = resolveProjectManifest(await json(join(root, 'dory.manifest.json')));
        assert.equal(app.id, 'local.' + slug);
        assert.equal(app.driver.id, 'local-' + slug);
        assert.equal(app.driver.httpEndpoint, 'endpoint');
        assert.deepEqual(app.driver.capabilities, ['catalog.list', 'schema.read', 'data.scan', 'data.query']);
        assert.deepEqual(app.driver.methods, ['monthly', 'stores', 'search', 'describeMetadata']);
        assert.deepEqual(
            app.driver.reads.map(read => read.method),
            app.driver.methods,
        );
        const files = await readdir(root, { recursive: true });
        assert.ok(files.includes('driver/src/orders.ts'));
        assert.ok(files.includes('tests/driver/orders.test.ts'));
        assert.ok(!files.includes('driver/src/items.ts'));
    }
});

test('Explorer drivers share a single manifest with their SDK, without UI or backend projects', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-explorer-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    for (const template of ['remote-driver', 'directory-driver']) {
        assert.throws(() => generate(cwd, template, '--template', template, '--backend', 'typescript'), /Omit --backend/);
        generate(cwd, template, '--template', template);
        const root = join(cwd, template);
        const app = resolveProjectManifest(await json(join(root, 'dory.manifest.json')));
        const config = projectConfigSchema.parse(await json(join(root, 'dory.config.json')));
        const pkg = await json(join(root, 'package.json'));
        assert.equal(app.type, 'datasource');
        assert.equal(app.apiVersion, template === 'remote-driver' ? 2 : 1);
        assert.equal(app.minHostVersion, '0.44.0');
        assert.equal(app.workspace.defaultView, 'explorer');
        assert.deepEqual(app.workspace.views, [{ id: 'explorer', builtin: 'dory.explorer' }]);
        assert.equal(app.driver.httpEndpoint, template === 'remote-driver' ? 'endpoint' : undefined);
        assert.deepEqual(app.driver.capabilities, ['catalog.list', 'schema.read', 'data.scan', 'data.query', 'data.insert']);
        assert.deepEqual(app.driver.methods, []);
        assert.equal(config.backend, undefined);
        assert.equal(config.frontend, undefined);
        assert.equal(pkg.dependencies['@getdory/app-protocol'], '1.2.0');
        assert.equal(pkg.devDependencies['@getdory/app-kit'], '1.2.0');
        assert.equal(pkg.dependencies.react, undefined);
        assert.equal(pkg.devDependencies.vite, undefined);
        assert.match(pkg.scripts.test, /^node --test /);
        const files = await readdir(root, { recursive: true });
        for (const file of ['frontend', 'backend', 'vite.config.ts', 'tests/frontend', 'playwright.config.ts']) assert.equal(files.includes(file), false, file);
        for (const file of [
            'driver/src/index.ts',
            'driver/src/items.ts',
            'driver/package-lock.json',
            'tests/driver/items.test.ts',
            'tests/driver/fixture.ts',
            '.github/workflows/ci.yml',
            'scripts/release.mjs',
            'AGENTS.md',
            'CLAUDE.md',
            'README.md',
            'README.zh.md',
            'README.ja.md',
            'README.es.md',
        ])
            assert.ok(files.includes(file), file);
        assert.match(await readFile(join(root, 'driver/src/index.ts'), 'utf8'), /features: manifest.driver/);
    }
});

test('portable projects keep their own pinned copies when the temporary registry exits', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-portable-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const version = (await json(new URL('../package.json', import.meta.url))).version;
    const files = ['app-protocol', 'app-kit'].map(name => 'getdory-' + name + '-' + version + '.tgz');
    for (const file of files) await writeFile(join(cwd, file), file);
    execFileSync(process.execPath, [cli, 'sample', '--template', 'remote-driver', '--yes', '--no-install'], {
        cwd,
        env: { ...process.env, DORY_PORTABLE_APP_KIT: cwd },
    });
    const root = join(cwd, 'sample');
    const project = await json(join(root, 'package.json'));
    assert.equal(project.dependencies['@getdory/app-protocol'], 'file:vendor/' + files[0]);
    assert.equal(project.devDependencies['@getdory/app-kit'], 'file:vendor/' + files[1]);
    for (const file of files) assert.equal(await readFile(join(root, 'vendor', file), 'utf8'), file);
});
