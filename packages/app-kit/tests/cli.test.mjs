import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const languages = ['en', 'zh', 'ja', 'es'];
async function scratch(t) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-cli-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}

async function project(t) {
    const cwd = await scratch(t);
    const manifest = {
        schemaVersion: 1,
        apiVersion: 1,
        id: 'local.example',
        type: 'connection',
        name: 'Example',
        publisher: 'local',
        version: '1.0.0',
        target: { drivers: ['duckdb'] },
        permissions: ['schema.read'],
        ui: { root: 'frontend/out', entry: '/' },
        workspace: { mode: 'composed', defaultView: 'home', views: [{ id: 'home', path: '/', title: 'Home' }] },
    };
    await mkdir(join(cwd, 'src'));
    await writeFile(join(cwd, 'dory.manifest.json'), JSON.stringify(manifest));
    await writeFile(join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', strict: true, types: [] }, include: ['src/main.ts'] }));
    await writeFile(join(cwd, 'index.html'), '<script type="module" src="/src/main.ts"></script>');
    await writeFile(join(cwd, 'src/main.ts'), 'document.title = "ready";');
    await writeFile(join(cwd, 'vite.config.mjs'), "console.log('PASSWORD=off-stream'); export default {};");
    return cwd;
}

function invoke(cwd, args, env = {}) {
    const { stdout, stderr, status } = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(stderr, '');
    assert.doesNotMatch(stdout, /off-stream/);
    const event = JSON.parse(stdout);
    assert.equal(event.schemaVersion, 1);
    assert.equal(status, event.event === 'result' ? 0 : 1, stdout);
    return event;
}

test('locale precedence, diagnostics and invalid arguments have stable machine codes', async t => {
    const cwd = await scratch(t);
    const env = { DORY_APP_LOCALE: 'es-MX', LC_ALL: 'ja_JP.UTF-8' };
    assert.equal(invoke(cwd, ['--help'], env).data.locale, 'es');
    assert.equal(invoke(cwd, ['--help'], { ...env, DORY_APP_LOCALE: '' }).data.locale, 'ja');
    assert.equal(invoke(cwd, ['--help', '--locale', 'zh-CN'], env).data.locale, 'zh');
    assert.equal(invoke(cwd, ['--help', '--locale', 'unk']).error.code, 'INVALID_LOCALE');
    const messages = new Set();
    for (const locale of languages) {
        const missing = invoke(cwd, ['doctor', '--locale', locale]);
        assert.equal(missing.command, 'doctor');
        assert.equal(missing.data.locale, locale);
        assert.equal(missing.error.code, 'MANIFEST_MISSING');
        messages.add(missing.error.message);
        const invalid = invoke(cwd, ['check', '--locale', locale, '--wrong']);
        assert.equal(invalid.command, 'check');
        assert.equal(invalid.data.locale, locale);
        assert.equal(invalid.error.code, 'INVALID_ARGUMENTS');
    }
    assert.equal(messages.size, 4);
    await writeFile(join(cwd, 'dory.manifest.json'), '{ "password":"off-stream" }');
    const invalid = invoke(cwd, ['check']);
    assert.equal(invalid.error.code, 'INVALID_MANIFEST');
    assert.ok(invalid.error.problems.length > 0);
});

test('docs index, local Markdown and search work outside a project with an invalid manifest', async t => {
    const cwd = await scratch(t);
    await writeFile(join(cwd, 'dory.manifest.json'), '{');
    for (const locale of languages) {
        const args = ['docs', '--locale', locale];
        const index = invoke(cwd, args).data;
        assert.ok(index.topics.some(item => item.id === 'quickstart'));
        assert.equal(index.apiVersion, 1);
        assert.equal(invoke(cwd, [...args, 'api.data']).data.markdown, await readFile(new URL('../docs/' + locale + '/api.data.md', import.meta.url), 'utf8'));
        assert.ok(invoke(cwd, [...args, '--search', 'aggregate']).data.topics.some(item => item.id === 'api.data'));
    }
    assert.equal(invoke(cwd, ['docs', '../package.json']).error.code, 'UNKNOWN_TOPIC');
    assert.equal(invoke(cwd, ['docs', 'quickstart', '--search', 'query']).error.code, 'INVALID_ARGUMENTS');
});

test('doctor, check, build and package return one result and keep tool output off the machine stream', async t => {
    const cwd = await project(t);
    assert.equal(invoke(cwd, ['doctor']).data.project, 'vite');
    assert.equal(invoke(cwd, ['check']).data.appId, 'local.example');
    assert.deepEqual(invoke(cwd, ['build', '--locale', 'zh']).data.outputs, ['frontend/out']);
    const packaged = invoke(cwd, ['package', '--target', 'desktop', '--locale', 'ja']);
    assert.equal(packaged.data.output, join(cwd, 'dist'));
    assert.deepEqual(packaged.data.checksums, JSON.parse(await readFile(join(cwd, 'dist/checksums.json'), 'utf8')));
    await writeFile(join(cwd, 'src/main.ts'), 'const value: number = "off-stream";');
    assert.equal(invoke(cwd, ['check']).error.code, 'TYPECHECK_FAILED');
});

for (const locale of languages) {
    test('preview streams private ready, error, reload and stop events in ' + locale, { timeout: 30000 }, async t => {
        const cwd = await project(t);
        const child = spawn(process.execPath, [cli, 'preview', '--json', '--locale', locale], {
            cwd,
            env: { ...process.env, DORY_DEV_NO_OPEN: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const done = once(child, 'exit');
        t.after(async () => {
            if (child.exitCode === null) child.kill('SIGKILL');
            await done;
        });
        let stderr = '';
        child.stderr.on('data', chunk => (stderr += chunk));
        const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        async function receive(name) {
            const { value } = await reader.next();
            assert.ok(value, stderr);
            assert.doesNotMatch(value, /off-stream|session=/);
            const event = JSON.parse(value);
            assert.equal(event.event, name, value);
            assert.equal(event.command, 'preview');
            assert.equal(event.data.locale, locale);
            return event;
        }
        await receive('built');
        const { data } = await receive('ready');
        const html = await (await fetch(data.url)).text();
        assert.ok(html.includes('lang="' + locale + '"'));
        const token = html.match(/name="dory-session" content="([^"]+)"/)[1];
        assert.ok(!JSON.stringify(data).includes(token));
        const entry = join(cwd, 'src/main.ts');
        await writeFile(entry, 'document.title = ;');
        const failed = await receive('error');
        assert.equal(failed.error.code, 'BUILD_FAILED');
        assert.equal(failed.data.recoverable, true);
        await writeFile(entry, 'document.title = "recovered";');
        await receive('reload');
        child.kill('SIGTERM');
        assert.equal((await receive('stopped')).data.reason, 'SIGTERM');
        assert.deepEqual(await done, [0, null]);
        assert.equal(stderr, '');
    });
}
