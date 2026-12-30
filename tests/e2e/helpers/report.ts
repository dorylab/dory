import { workingCopy } from './report-working-copy';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import type { Page } from '@playwright/test';

export async function chooseReportMode(page: Page, mode: 'View' | 'Edit' | 'Source') {
    const toolbar = page.getByTestId('report-toolbar');
    const edit = toolbar.getByRole('button', { name: 'Edit', exact: true });
    const more = toolbar.locator('[data-report-more]');
    const editing = toolbar.locator('input[aria-label="Title"]');
    await toolbar.waitFor();
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
    if (mode === 'Source') {
        if (!(await editing.isVisible())) await edit.click();
        // Source editing is reserved for Markdown that cannot be represented as editable blocks.
        return page.getByRole('button', { name: 'Open Source', exact: true }).first().click();
    }
    const name = mode === 'View' ? 'Cancel' : mode;
    const button = toolbar.getByRole('button', { name, exact: true });
    if (mode === 'Edit' && !(await editing.isVisible())) {
        await edit.click();
        return;
    }
    await editing.waitFor();
    if (await button.isVisible()) return button.click();
    await more.click();
    const menu = page.locator('[data-slot="popover-content"]').filter({ has: page.getByRole('button', { name, exact: true }) });
    await menu.getByRole('button', { name, exact: true }).click();
    if ((await menu.isVisible()) && !(await page.getByRole('alertdialog').isVisible())) await page.keyboard.press('Escape');
}

export async function replaceReportSource(page: Page, body: string) {
    const input = page.getByTestId('markdown-source').locator('textarea').first();
    // Monaco chooses shortcuts from the browser user agent, which can differ
    // from the host OS when Playwright emulates Desktop Chrome.
    const modifier = (await page.evaluate(() => navigator.userAgent.includes('Macintosh'))) ? 'Meta' : 'Control';
    await input.press(`${modifier}+A`);
    await page.keyboard.insertText(body);
}

export async function pendingReport(page: Page): Promise<WorkDocumentView> {
    const local = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find(key => key.startsWith('["report-editor",'));
        if (!key) return null;
        const entry = JSON.parse(sessionStorage.getItem(key)!);
        return entry.view ?? entry;
    });
    const view = local ?? workingCopy(page);
    if (!view) throw new Error('No pending report edit');
    return view;
}
