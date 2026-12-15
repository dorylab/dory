// Run after building the public SDK and UI packages with Chromium installed.
// DORY_HOT_UPDATES=100 node --test packages/app-kit/tests/hmr.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const kit = fileURLToPath(new URL('../', import.meta.url));
const runs = Number(process.env.DORY_HOT_UPDATES ?? 3);
async function project(t, template) {
    const dir = await mkdtemp(join(kit, '.hmr-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const cwd = join(dir, template);
    execFileSync(process.execPath, [join(kit, '../create-app/index.mjs'), cwd, '--template', template, '--yes', '--no-install']);
    // Copy the npm package layout. Relative imports into workspace source
    // would let Vite treat the SDK and the provider as app components.
    for (const name of ['app-sdk', 'app-ui']) {
        const dest = join(cwd, 'node_modules/@getdory', name);
        await mkdir(dest, { recursive: true });
        for (const file of ['package.json', 'dist', ...(name === 'app-ui' ? ['styles.css'] : [])]) {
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
        const child = spawn(process.execPath, [join(kit, 'src/cli.mjs'), 'preview'], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DORY_DEV_NO_OPEN: '1' } });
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
        await app.evaluate(() => (window.mountMarker = 'original'));
        const file = join(cwd, 'src/App.tsx');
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
        await appendFile(join(cwd, 'src/styles.css'), '\nbody { --kit-example: updated; }');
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
