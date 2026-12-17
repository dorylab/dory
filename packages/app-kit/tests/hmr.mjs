// Run after building the public SDK and UI packages with Chromium installed.
// DORY_HOT_UPDATES=100 node --test packages/app-kit/tests/hmr.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

import { compile } from '../src/compile.mjs';
import { createPreview } from '../src/preview.mjs';

const kit = fileURLToPath(new URL('../', import.meta.url));
const runs = Number(process.env.DORY_HOT_UPDATES ?? 3);
async function project(t, template, backend = false) {
    const dir = await mkdtemp(join(kit, '.hmr-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const cwd = join(dir, template);
    execFileSync(process.execPath, [join(kit, '../create-app/index.mjs'), cwd, '--template', template, '--yes', '--no-install', ...(backend ? ['--backend', 'typescript'] : [])]);
    // DORY_APP_TEST_MODULES may point to the installed modules of a full
    // generated project. Otherwise install ordinary npm dependencies once.
    const pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
    const modules = join(cwd, 'node_modules');
    if (process.env.DORY_APP_TEST_MODULES) {
        await cp(process.env.DORY_APP_TEST_MODULES, modules, { recursive: true, mode: constants.COPYFILE_FICLONE });
    } else {
        const external = Object.fromEntries(Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([name]) => !name.startsWith('@getdory/')));
        await writeFile(join(cwd, 'package.json'), JSON.stringify({ ...pkg, dependencies: external, devDependencies: {} }));
        execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd });
        await writeFile(join(cwd, 'package.json'), JSON.stringify(pkg));
    }
    for (const name of ['app-sdk', 'app-ui', 'app-protocol', 'app-kit', ...(backend ? ['app-backend'] : [])]) {
        const dest = join(modules, '@getdory', name);
        await mkdir(dest, { recursive: true });
        for (const file of ['package.json', 'dist', ...(name === 'app-ui' ? ['styles.css', 'fonts'] : []), ...(name === 'app-kit' ? ['testing.mjs', 'testing.d.mts'] : [])]) {
            await cp(join(kit, '..', name, file), join(dest, file), { recursive: true });
        }
    }
    return cwd;
}

for (const [template, title] of [
    ['event-explorer', 'Event Explorer'],
    ['local-notes', 'Local Notes'],
]) {
    test(template + ' preserves state across hot updates and recovers from a syntax error', { timeout: 150000 }, async t => {
        const cwd = await project(t, template);
        const child = spawn(process.execPath, [join(kit, 'src/cli.mjs'), 'preview'], {
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, DORY_APP_LOCALE: 'en', DORY_DEV_NO_OPEN: '1' },
        });
        t.after(async () => {
            if (child.exitCode !== null || child.signalCode) return;
            const exited = once(child, 'exit');
            child.kill('SIGINT');
            await exited;
        });
        const ready = Promise.withResolvers();
        let stderr = '';
        child.stderr.on('data', text => (stderr += text));
        child.on('exit', () => ready.reject(Error(stderr)));
        createInterface({ input: child.stdout }).on('line', line => {
            const url = line.match(/http:\/\/127\.0\.0\.1:\d+\/_kit\/[0-9a-f-]+/);
            if (url) ready.resolve(url[0]);
        });
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage();
        page.setDefaultTimeout(12000);
        await page.goto(await ready.promise);
        const frame = page.frameLocator('iframe');
        await frame.getByText(title, { exact: true }).waitFor();
        await frame.locator('td').first().waitFor();
        if (template === 'event-explorer') await frame.getByRole('searchbox').fill('draft');
        else {
            await frame.getByRole('button', { name: 'Next' }).click();
            await frame.getByText(/Rows 51/).waitFor();
        }
        const app = page.frames()[1];
        assert.notEqual(new URL(page.url()).origin, new URL(app.url()).origin);
        assert.equal(await app.evaluate(() => window.origin), 'null');
        assert.equal(await app.evaluate(() => !!document.querySelector('meta[name=dory-session]')), false);
        await page.locator('#theme').selectOption('dark');
        await app.waitForFunction(() => document.querySelector('.dory-root').style.colorScheme === 'dark');
        await app.evaluate(() => (window.mountMarker = 'original'));
        const file = join(cwd, 'frontend/src/App.tsx');
        const source = await readFile(file, 'utf8');
        await writeFile(file, source + '\nexport const broken = ;');
        await page.waitForFunction(() => document.querySelector('output').textContent.length > 0);
        await frame.getByText(title, { exact: true }).waitFor();
        const times = [];
        for (let i = 1; i <= runs; i++) {
            const started = performance.now();
            const label = title + ' edit ' + i + '!';
            await writeFile(file, source.replace(title, label));
            await app.waitForFunction(value => document.body.textContent.includes(value), label);
            times.push(Math.round(performance.now() - started));
        }
        await appendFile(join(cwd, 'frontend/src/styles.css'), '\nbody { --kit-example: updated; }');
        await app.waitForFunction(() => getComputedStyle(document.body).getPropertyValue('--kit-example').trim() === 'updated');
        assert.equal(await app.evaluate(() => window.mountMarker), 'original');
        assert.equal(await page.locator('output').innerText(), '');
        if (template === 'event-explorer') assert.equal(await frame.getByRole('searchbox').inputValue(), 'draft');
        else await frame.getByText(/Rows 51/).waitFor();
        await page.getByRole('button', { name: 'Reload' }).click();
        await app.waitForFunction(() => !window.mountMarker);
        await frame.locator('td').first().waitFor();
        times.sort((a, b) => a - b);
        t.diagnostic(runs + ' updates, median ' + times[Math.floor(runs / 2)] + ' ms, p95 ' + times[Math.ceil(runs * 0.95) - 1] + ' ms');
    });
}

for (const template of ['event-explorer', 'local-notes', 'blank', 'blank-datasource']) {
    test(template + ' displays four languages in the preview toolbar, manifest and SDK frame', { timeout: 60000 }, async t => {
        const root = await project(t, template);
        const manifest = JSON.parse(await readFile(join(root, 'dory.manifest.json'), 'utf8'));
        const assets = await compile(root, new AbortController().signal, manifest);
        const preview = await createPreview({ root, snapshot: () => ({ manifest, assets }), locale: 'ja' });
        t.after(() => preview.close());
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({ locale: 'en-US' });
        page.setDefaultTimeout(12000);
        await page.goto(preview.url);
        const frame = page.frameLocator('iframe');
        const view = manifest.workspace.views[0];
        for (const [locale, button, greeting] of [
            ['ja', '再読み込み', 'こんにちは、Dory'],
            ['zh', '重新加载', '你好，Dory'],
            ['es', 'Recargar', 'Hola, Dory'],
            ['en', 'Reload', 'Hello Dory'],
        ]) {
            if (locale === 'ja') assert.equal(await page.locator('#locale').inputValue(), 'ja');
            else await page.locator('#locale').selectOption(locale);
            const title = locale === 'en' ? view.title : view.titleI18n[locale];
            await frame.locator('.dory-root[lang="' + locale + '"] h1').waitFor();
            assert.equal(await page.locator('#page option:checked').textContent(), title);
            assert.equal(await page.locator('#reload').textContent(), button);
            assert.equal(await frame.locator('h1').textContent(), template.startsWith('blank') ? greeting : title);
            if (!template.startsWith('blank'))
                await frame
                    .locator('td')
                    .first()
                    .waitFor()
                    .catch(async error => {
                        t.diagnostic([locale, (await frame.locator('body').innerText()).slice(0, 350)].join(' '));
                        throw error;
                    });
            if (locale === 'zh' && template === 'event-explorer') {
                const keyword = frame.getByRole('searchbox', { name: '搜索事件' });
                await keyword.fill('no-event-like-this');
                await keyword.press('Enter');
                await frame.getByText('最近 15 分钟没有匹配的事件。').waitFor();
                const saved = page.waitForResponse(
                    response =>
                        response.url().endsWith('/_kit/call') &&
                        response.request().postDataJSON()?.method === 'saveViewState' &&
                        response.request().postDataJSON()?.params.state.keyword === '',
                );
                await keyword.fill('');
                await keyword.press('Enter');
                await saved;
                await frame.locator('td').first().waitFor();
            }
            if (locale === 'es' && template === 'local-notes') {
                await frame.getByRole('button', { name: 'Abrir el explorador' }).click();
                await page.getByText('Abre la aplicación en Dory Desktop para usar las vistas integradas.').waitFor();
            }
        }
    });
}

for (const template of ['blank', 'blank-datasource', 'event-explorer', 'local-notes']) {
    test(template + ' full stack preview uses QuickJS and fresh contracts in four locales', { timeout: 90000 }, async t => {
        const root = await project(t, template, true);
        const cli = spawn(process.execPath, [join(kit, 'src/cli.mjs'), 'preview', '--json', '--locale', 'en'], {
            cwd: root,
            env: { ...process.env, DORY_DEV_NO_OPEN: '1' },
            stdio: ['ignore', 'pipe', 'inherit'],
        });
        const exited = once(cli, 'exit');
        t.after(async () => {
            if (cli.exitCode === null) cli.kill('SIGINT');
            await exited;
        });
        const initial = Promise.withResolvers();
        const calls = [];
        const output = [];
        createInterface({ input: cli.stdout }).on('line', line => {
            const event = JSON.parse(line);
            output.push(event);
            if (event.event === 'ready') {
                assert.equal(event.data.hmr, 'vite');
                initial.resolve(event.data.url);
            }
            if (event.event === 'error' && !event.data.recoverable) initial.reject(new Error(line));
            if (event.event === 'backend-call') calls.push(event.data);
        });
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        await page.goto(await initial.promise);
        const frame = page.frameLocator('iframe');
        try {
            for (const locale of ['en', 'ja', 'es', 'zh']) {
                if (locale !== 'en') await page.locator('#locale').selectOption(locale);
                await frame.locator('.dory-root[lang="' + locale + '"]').waitFor();
                if (template === 'blank') await frame.locator('strong').filter({ hasText: ' · ' }).waitFor();
                if (template === 'blank-datasource') await frame.getByText('notes · pinned').waitFor();
                if (template === 'event-explorer')
                    await frame
                        .locator('section strong')
                        .filter({ hasText: /10[,. ]?000/ })
                        .waitFor();
                if (template === 'local-notes') await frame.locator('td').first().waitFor();
                if (locale !== 'en') continue;
                await page.locator('#inspector > summary').filter({ hasText: 'QuickJS' }).waitFor();
                assert.ok((await page.locator('#contract pre').textContent()).includes('contractVersion'));
                if (template === 'local-notes') {
                    await frame.getByRole('button', { name: 'Add to favorites' }).first().click();
                    await frame.getByRole('button', { name: 'Remove from favorites' }).first().waitFor();
                    await frame.getByRole('combobox').selectOption('favorites');
                    await frame.getByRole('button', { name: 'Remove from favorites' }).first().waitFor();
                    assert.ok(calls.find(call => call.operations.includes('driver.invoke')));
                }
                if (template === 'event-explorer') {
                    await frame.getByRole('button', { name: 'Stream summary' }).click();
                    await frame.getByText('▂▃▅▇▆▅▃▅▇▆▄▂▁▃▄▅').waitFor();
                    await frame.getByRole('button', { name: 'Stream summary' }).waitFor();
                    await frame.getByRole('searchbox').fill('draft');
                    const file = join(root, 'backend/src/index.ts');
                    const before = await readFile(file, 'utf8');
                    await writeFile(file, before + '\nconst invalid = ;');
                    await page.waitForFunction(() => document.querySelector('output').textContent.length > 0);
                    const timeOrigin = await page.frames()[1].evaluate(() => performance.timeOrigin);
                    const previous = output.filter(e => e.event === 'backend-built').length;
                    await writeFile(file, before.replace('return bins;', 'return bins.map(value => value * 2);'));
                    const built = async n => {
                        const start = Date.now();
                        while (output.filter(e => e.event === 'backend-built').length < n) {
                            if (Date.now() - start > 12000) throw Error('Backend rebuild timed out');
                            await new Promise(resolve => setTimeout(resolve, 10));
                        }
                    };
                    await built(previous + 1);
                    assert.equal(await frame.getByRole('searchbox').inputValue(), 'draft');
                    assert.equal(await page.frames()[1].evaluate(() => performance.timeOrigin), timeOrigin);
                    await frame.getByRole('searchbox').fill('');
                    await frame.getByRole('searchbox').press('Enter');
                    await frame.locator('section strong').filter({ hasText: '20,000' }).waitFor();
                    const timings = [];
                    for (let i = 0; i < runs; i++) {
                        const start = performance.now();
                        await writeFile(file, before.replace('return bins;', 'return bins.map(value => value * ' + (3 + i) + ');'));
                        await built(previous + i + 2);
                        timings.push(Math.round(performance.now() - start));
                    }
                    t.diagnostic('Backend ' + runs + ' updates, p95 ' + timings.sort((a, b) => a - b)[Math.ceil(runs * 0.95) - 1] + ' ms');
                    await writeFile(file, before);
                    await built(previous + runs + 2);
                    await frame.getByRole('searchbox').press('Enter');
                    await frame.locator('section strong').filter({ hasText: '10,000' }).waitFor();

                    // A mock-only edit is a new backend revision even if the compiled
                    // handler bytes and the client contract are both identical.
                    const draft = frame.getByRole('searchbox');
                    await draft.fill('pending');
                    const previousBuild = () => output.findLast(event => event.event === 'backend-built').data;
                    const initial = previousBuild();
                    await writeFile(join(root, 'fixtures/services/model/generate.json'), JSON.stringify({ chunks: ['fresh', ' mock'] }));
                    await built(previous + runs + 3);
                    assert.notEqual(previousBuild().backendDigest, initial.backendDigest);
                    assert.equal(previousBuild().contract, initial.contract);
                    await frame.getByRole('button', { name: 'Stream summary' }).click();
                    await frame.getByText('fresh mock').waitFor();
                    assert.equal(await draft.inputValue(), 'pending');
                    const view = page.frames()[1];
                    assert.equal(await view.evaluate(() => performance.timeOrigin), timeOrigin);

                    // Check the whole candidate before replacing generated types.
                    const sourcePath = join(root, 'shared/contract.ts');
                    const generatedPath = join(root, '.dory/generated/contract.json');
                    const source = await readFile(sourcePath, 'utf8');
                    const prior = await readFile(generatedPath, 'utf8');
                    await writeFile(sourcePath, source.replace('z.array(z.number()).length(48)', 'z.string()'));
                    await page.waitForFunction(() => document.querySelector('output').textContent.length > 0);
                    assert.equal(await readFile(generatedPath, 'utf8'), prior);
                    assert.equal(await draft.inputValue(), 'pending');
                    await writeFile(sourcePath, source.replace('.max(2048)', '.max(2047)'));
                    await built(previous + runs + 4);
                    assert.notEqual(previousBuild().contract, initial.contract);
                    assert.notEqual(await readFile(generatedPath, 'utf8'), prior);
                    await view.waitForFunction(old => performance.timeOrigin !== old, timeOrigin);
                    await frame.locator('section strong').filter({ hasText: '10,000' }).waitFor();
                }
            }
            assert.ok(calls.length >= 4);
            assert.ok(calls.every(call => !call.error || call.error === 'CANCELLED'));
            assert.doesNotMatch(JSON.stringify(calls), /sample events|Triage overnight|Upstream timeout/i);
        } catch (error) {
            t.diagnostic(JSON.stringify(output.slice(-10)));
            t.diagnostic((await frame.locator('body').innerText()).slice(0, 500));
            throw error;
        }
    });
}
