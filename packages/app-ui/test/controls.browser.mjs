// After building the package, run `node --test packages/app-ui/test/controls.browser.mjs`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium, expect, firefox, webkit } from '@playwright/test';
import { build } from 'esbuild';

const { outputFiles } = await build({
    bundle: true,
    write: false,
    jsx: 'automatic',
    stdin: {
        resolveDir: import.meta.dirname,
        loader: 'jsx',
        contents: `
                import { useState } from 'react';
                import { createRoot } from 'react-dom/client';
                import { Button, Dialog, Select } from '../dist/index.js';

                window.events = [];
                function Example() {
                    const [open, setOpen] = useState(false);
                    const [value, setValue] = useState('');
                    return <>
                        <Button onClick={() => setOpen(true)}>Edit</Button>
                        {open && <Dialog title="Notes" closeLabel="Dismiss" onClose={() => setOpen(false)}>
                            <form>
                                <Select aria-label="Filter" name="filter" value={value}
                                    onValueChange={v => window.events.push(['value', v])}
                                    onChange={e => {
                                        window.events.push([e.currentTarget.tagName, e.currentTarget.value]);
                                        setValue(e.currentTarget.value);
                                    }}>
                                    <option value="">All</option>
                                    <optgroup label="Views" disabled><option>Private</option></optgroup>
                                    <option value="v:pinned">Pinned</option>
                                </Select>
                            </form>
                        </Dialog>}
                    </>;
                }
                createRoot(document.getElementById('app')).render(<Example />);
            `,
    },
});
for (const engine of [chromium, firefox, webkit]) {
    test(engine.name() + ' preserves plugin form events, theme and nested dialog focus in a sandboxed frame', async t => {
        const browser = await engine.launch();
        t.after(() => browser.close());
        const page = await browser.newPage();
        await page.setContent('<iframe name="plugin" sandbox="allow-scripts" width="420" height="380" srcdoc="<div id=app></div>"></iframe>');
        const frame = page.frame({ name: 'plugin' });
        await frame.addStyleTag({ content: await readFile(new URL('../styles.css', import.meta.url), 'utf8') });
        await frame.addScriptTag({ content: outputFiles[0].text });
        const edit = frame.getByRole('button', { name: 'Edit' });
        const dialog = frame.getByRole('dialog', { name: 'Notes' });
        const select = frame.getByRole('combobox', { name: 'Filter' });
        await edit.press('Enter');
        await expect(dialog).toBeVisible();
        await select.press('p');
        await expect(select).toHaveText('Pinned');
        assert.deepEqual(await frame.evaluate(() => window.events), [
            ['value', 'v:pinned'],
            ['SELECT', 'v:pinned'],
        ]);
        const formData = () => frame.locator('form').evaluate(form => new FormData(form).getAll('filter'));
        assert.deepEqual(await formData(), ['v:pinned']);
        await select.click();
        const menu = frame.locator('[data-slot="select-content"]');
        await expect(frame.getByRole('option', { name: 'Private' })).toBeDisabled();
        const color = await menu.evaluate(el => getComputedStyle(el).backgroundColor);
        await frame.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
        await expect(menu).not.toHaveCSS('background-color', color);
        await frame.getByRole('option', { name: 'All' }).click();
        await expect(select).toHaveText('All');
        assert.deepEqual(await formData(), ['']);
        await select.click();
        await expect(menu).toBeVisible();
        await expect.poll(() => menu.evaluate(el => el.contains(document.activeElement))).toBe(true);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(select).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(edit).toBeFocused();
        await edit.click();
        await frame.getByRole('button', { name: 'Dismiss' }).click();
        await expect(dialog).toBeHidden();
    });
}
