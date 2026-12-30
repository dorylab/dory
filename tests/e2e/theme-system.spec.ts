import { expect, test, type Page } from '@playwright/test';

test.use({ locale: 'en-US', colorScheme: 'light' });

async function openWorkspace(page: Page, section: string) {
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + organization + '/' + section);
}

async function selectPalette(page: Page, name: string, scaled = false) {
    const trigger = page.locator('#theme-selector');
    await trigger.click();
    const group = page.getByRole('group', { name: scaled ? 'Compact' : 'Standard', exact: true });
    await group.getByRole('option', { name, exact: true }).click();
    const key = name.toLowerCase() + (scaled ? '-scaled' : '');
    await expect(page.locator('body')).toHaveClass(new RegExp('\\btheme-' + key + '(?:\\s|$)'));
    await expect(trigger.locator('[data-slot="select-value"]')).toHaveText(name);
    if (scaled) await expect(trigger.getByText('Compact', { exact: true })).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

async function themeColors(page: Page) {
    const trigger = page.locator('#theme-selector');
    // Enter keyboard modality even when the previous action was a pointer selection.
    await page.keyboard.press('Tab');
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await expect.poll(() => trigger.evaluate(node => node.matches(':focus-visible'))).toBe(true);
    await trigger.evaluate(node => Promise.allSettled(node.getAnimations().map(animation => animation.finished)));
    const colors = await trigger.evaluate(node => {
        const sidebar = document.querySelector('[data-slot="sidebar-inner"]');
        if (!sidebar) throw new Error('The workspace sidebar is missing');
        const body = getComputedStyle(document.body);
        const nav = getComputedStyle(sidebar);
        const control = getComputedStyle(node);
        return {
            primary: body.getPropertyValue('--primary').trim(),
            chart: body.getPropertyValue('--chart-1').trim(),
            sidebar: nav.getPropertyValue('--sidebar-primary').trim(),
            sidebarRing: nav.getPropertyValue('--sidebar-ring').trim(),
            ring: control.getPropertyValue('--ring').trim(),
            focusShadow: control.boxShadow,
        };
    });
    for (const [token, color] of Object.entries(colors)) expect(color, token).not.toMatch(/^(none)?$/);
    expect(colors.ring).toEqual(colors.primary);
    expect(colors.sidebar).toEqual(colors.primary);
    expect(colors.sidebarRing).toEqual(colors.ring);
    expect(colors.chart).toEqual(colors.primary);
    return colors;
}

async function checkRadii(page: Page) {
    // Use the browser's compiled utilities, including the body-level scaled theme override.
    const ratios = await page.locator('#theme-selector').evaluate(trigger => {
        const probe = document.createElement('div');
        probe.hidden = true;
        document.body.appendChild(probe);
        try {
            const radius = (node: Element) => parseFloat(getComputedStyle(node).borderTopLeftRadius);
            probe.style.borderRadius = 'var(--radius)';
            const base = radius(probe);
            probe.style.removeProperty('border-radius');
            const sizes = ['sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl'].map(size => {
                probe.className = 'rounded-' + size;
                return radius(probe) / base;
            });
            return { sizes, trigger: radius(trigger) / base };
        } finally {
            probe.remove();
        }
    });
    [0.6, 0.8, 1, 1.4, 1.8, 2.2, 2.6].forEach((ratio, index) => expect(ratios.sizes[index]).toBeCloseTo(ratio, 2));
    expect(ratios.trigger).toBeCloseTo(ratios.sizes[1], 2);
}

test('Appearance applies the palette to controls, sidebar and charts and restores it after reload', async ({ page, context }) => {
    await openWorkspace(page, 'settings/appearance');
    const palette = page.locator('#theme-selector');
    await expect(palette).toBeVisible();
    const original = (await context.cookies()).filter(cookie => cookie.name === 'active_theme');
    const originalMode = await page.evaluate(() => localStorage.getItem('theme'));
    const mode = page.getByRole('combobox').filter({ hasText: /^(System|Dark|Light)$/ });
    try {
        await mode.click();
        await page.getByRole('option', { name: 'Light', exact: true }).click();
        await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
        await selectPalette(page, 'Blue');
        const blue = await themeColors(page);
        await checkRadii(page);

        await selectPalette(page, 'Green');
        const green = await themeColors(page);
        const surface = () => page.locator('body').evaluate(node => getComputedStyle(node).getPropertyValue('--background').trim());
        const lightSurface = await surface();
        for (const key of Object.keys(blue) as (keyof typeof blue)[]) expect(green[key], key).not.toBe(blue[key]);

        await mode.click();
        await page.getByRole('option', { name: 'Dark', exact: true }).click();
        await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
        await expect.poll(surface).not.toBe(lightSurface);
        await selectPalette(page, 'Amber', true);
        const amber = await themeColors(page);
        expect(amber.primary).not.toBe(green.primary);
        await checkRadii(page);

        await page.reload();
        await expect(mode).toHaveText('Dark');
        await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
        await expect(page.locator('body')).toHaveClass(/\btheme-amber-scaled\b/);
        await expect(palette.locator('[data-slot="select-value"]')).toHaveText('Amber');
        await expect(palette.getByText('Compact', { exact: true })).toBeVisible();
        expect(await themeColors(page)).toEqual(amber);
    } finally {
        await context.clearCookies({ name: 'active_theme' });
        await context.addCookies(original);
        await page.evaluate(value => {
            if (value === null) localStorage.removeItem('theme');
            else localStorage.setItem('theme', value);
        }, originalMode);
    }
});

test('Command search moves its highlight with the keyboard and leaves other matches unhighlighted', async ({ page }) => {
    const aiModelOptions = ['Alpha', 'Beta'].map(name => ({ id: 'fixture', modelId: name, label: 'Palette ' + name }));
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [] } }));
    await page.route('**/api/data-agent?view=ai-models', route => route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', defaultModelKey: null, aiModelOptions } }));
    await openWorkspace(page, 'work');
    await page.getByTestId('agent-composer').getByRole('button', { name: 'AI model' }).click();
    const dialog = page.getByRole('dialog', { name: 'AI model' });
    const search = dialog.getByRole('combobox');
    await search.fill('Palette');
    const results = dialog.getByRole('option');
    await expect(results).toHaveCount(2);
    const first = results.first();
    const second = results.last();
    await search.press('Home');
    await expect(first).toHaveAttribute('data-selected', 'true');
    await expect(second).toHaveAttribute('data-selected', 'false');
    const transparent = 'rgba(0, 0, 0, 0)';
    await expect(second).toHaveCSS('background-color', transparent);
    await expect(first).not.toHaveCSS('background-color', transparent);
    const highlight = await first.evaluate(row => getComputedStyle(row).backgroundColor);
    await search.press('ArrowDown');
    await expect(first).toHaveAttribute('data-selected', 'false');
    await expect(first).toHaveCSS('background-color', transparent);
    await expect(second).toHaveAttribute('data-selected', 'true');
    await expect(second).toHaveCSS('background-color', highlight);
    await search.press('Escape');
    await expect(dialog).toHaveCount(0);
});
