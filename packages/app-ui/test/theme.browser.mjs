// Run after building app-sdk and app-ui with node --test packages/app-ui/test/*.browser.mjs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, expect, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';

async function bundle(contents) {
    const { outputFiles } = await build({
        bundle: true,
        write: false,
        jsx: 'automatic',
        alias: { '@': resolve(import.meta.dirname, '../../../apps/web') },
        stdin: { contents, resolveDir: import.meta.dirname, loader: 'jsx' },
    });
    return outputFiles[0].text;
}

const host = await bundle(`
    import { createStore } from 'jotai/vanilla';
    import { readAppTheme, syncAppTheme } from '../../../apps/web/lib/apps/theme';

    const store = createStore();
    window.addEventListener('message', ({ source, data, ports }) => {
        if (source !== document.querySelector('iframe').contentWindow || data.type !== 'dory:hello') return;
        const [port] = ports;
        syncAppTheme(port, store);
        port.onmessage = ({ data: { id, method } }) => {
            if (method === 'ready') port.postMessage({ id });
            if (method === 'getContext') port.postMessage({ id, result: { locale: 'en', ...readAppTheme(store) } });
        };
    });
`);
const plugin = await bundle(`
    import { createRoot } from 'react-dom/client';
    import { Button, DoryProvider, Input, NavigationItem, Select } from '../dist/index.js';

    createRoot(document.getElementById('app')).render(<DoryProvider>
        <Input aria-label="Draft" />
        <Button>Apply</Button>
        <NavigationItem aria-current="page">Reports</NavigationItem>
        <span style={{ color: 'var(--chart-3)' }}>Revenue</span>
        <Select aria-label="Filter"><option>All</option><option>Pinned</option></Select>
    </DoryProvider>);
`);
const styles = await readFile(new URL('../styles.css', import.meta.url), 'utf8');

// Engines serialize mixed colors as either oklab() or sRGB. Compare both on the same canvas color space.
function background(element) {
    const context = document.createElement('canvas').getContext('2d');
    context.fillStyle = getComputedStyle(element).backgroundColor;
    return context.fillStyle;
}

for (const engine of [chromium, firefox, webkit]) {
    test(engine.name() + ' follows the live host palette, fonts and density without replacing the frame', async t => {
        const browser = await engine.launch();
        t.after(() => browser.close());
        const page = await browser.newPage();
        await page.route('http://dory.test/**', async route => {
            const { pathname } = new URL(route.request().url());
            if (pathname === '/ui.js') return route.fulfill({ contentType: 'text/javascript', body: plugin });
            if (pathname === '/dory-app/workspace') {
                return route.fulfill({ contentType: 'text/html', body: '<style>' + styles + '</style><div id="app"></div><script src="/ui.js"></script>' });
            }
            if (/^\/dory-app\/fonts\/[\w-]+\.woff2$/.test(pathname)) {
                return route.fulfill({
                    contentType: 'font/woff2',
                    headers: { 'Access-Control-Allow-Origin': '*' },
                    body: await readFile(new URL('../' + pathname.slice('/dory-app/'.length), import.meta.url)),
                });
            }
            return route.fulfill({ contentType: 'text/html', body: '<body><span id="active"></span><span id="highlight"></span></body>' });
        });
        await page.goto('http://dory.test/');
        await page.addStyleTag({
            content: `
                body {
                    font: 400 1rem/1.5 fontSans; --primary: #123456; --ring: #414243;
                    --radius: 12.5px; --spacing: 4px; --control-spacing: 4px;
                    --chart-3: #214365; --private: #ffffff;
                    --accent: color-mix(in oklab, var(--primary) 15%, white);
                    --sidebar-accent: color-mix(in oklab, var(--primary) 30%, white);
                }
                #active { background: var(--sidebar-accent) }
                #highlight { background: var(--accent) }
                body.compact {
                    font-family: fontMono; --primary: #336699; --chart-3: #456789;
                    --radius: 0px; --text-sm: .8rem; --spacing: 3px; --control-spacing: 3px; --app-shadow: none;
                }
                .dark body { --primary: #c4dfff; --ring: #8191a1; --popover: #222333; }
            `,
        });
        await page.addScriptTag({ content: host });
        await page.evaluate(() => {
            const iframe = document.createElement('iframe');
            iframe.sandbox = 'allow-scripts';
            iframe.src = '/dory-app/workspace#dory-nonce=12345678-aaaa-bbbb-cccc-123456789012';
            iframe.width = '480';
            iframe.height = '360';
            document.body.append(iframe);
        });
        const frame = page.frameLocator('iframe');
        const draft = frame.getByRole('textbox', { name: 'Draft' });
        const apply = frame.getByRole('button', { name: 'Apply' });
        const active = frame.getByRole('button', { name: 'Reports' });
        await expect(apply).toHaveCSS('background-color', 'rgb(18, 52, 86)');
        await expect(apply).toHaveCSS('height', '36px');
        await expect(apply).toHaveCSS('border-radius', '10px');
        await draft.fill('Keep this draft');
        await apply.focus();
        await page.evaluate(() => {
            document.body.className = 'compact';
            document.documentElement.style.fontSize = '20px';
        });
        await expect(apply).toHaveCSS('background-color', 'rgb(51, 102, 153)');
        await expect(apply).toHaveCSS('height', '27px');
        await expect(apply).toHaveCSS('border-radius', '0px');
        await expect(draft).toHaveCSS('box-shadow', 'none');
        await expect(apply).toHaveCSS('font-size', '16px');
        await expect(apply).toHaveCSS('font-family', /fontMono/);
        assert.ok(await apply.evaluate(async () => (await document.fonts.load('16px fontMono')).length));
        await expect(frame.getByText('Revenue')).toHaveCSS('color', 'rgb(69, 103, 137)');
        assert.equal(await active.evaluate(background), await page.locator('#active').evaluate(background));
        assert.equal(await active.evaluate(el => getComputedStyle(el).getPropertyValue('--private')), '');

        const select = frame.getByRole('combobox', { name: 'Filter' });
        await select.press('ArrowDown');
        const menu = frame.locator('[data-slot="select-content"]');
        await expect(menu).toBeVisible();
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        await expect(frame.locator('html')).toHaveAttribute('data-theme', 'dark');
        await expect(menu).toHaveCSS('background-color', 'rgb(34, 35, 51)');
        await expect(select).toHaveCSS('border-color', 'rgb(129, 145, 161)');
        const highlighted = menu.locator('[data-highlighted]');
        await expect(highlighted).toHaveCount(1);
        assert.equal(await highlighted.evaluate(background), await page.locator('#highlight').evaluate(background));
        await page.keyboard.press('Escape');
        await expect(draft).toHaveValue('Keep this draft');
        await page.evaluate(() => document.body.classList.remove('compact'));
        await expect(draft).not.toHaveCSS('box-shadow', 'none');
        await expect(apply).toHaveCSS('border-radius', '10px');
    });
}
