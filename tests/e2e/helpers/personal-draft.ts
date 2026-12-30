import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';

export async function exercisePersonalDraft(page: Page) {
    const organization = new URL(page.url()).pathname.split('/')[1];
    const result = await page.request.post('/api/actions/execute', {
        data: {
            actionId: 'report.create',
            input: { requestId: randomUUID(), title: 'Report draft test', body: '## Sales\n\nInitial summary.', visuals: [], scope: { connectionIds: [], connectionMode: 'auto' } },
        },
    });
    const response = await result.json();
    expect(response.ok, response.message).toBe(true);
    const id = response.data.document.id;
    const read = async () => (await page.request.get('/api/work-documents/' + id)).json();
    const before = await read();
    expect(before.document.content.layouts.unified).toBe(true);
    await page.goto('/' + organization + '/reports/' + id);
    const toolbar = page.getByTestId('report-toolbar');
    await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
    const title = toolbar.getByRole('textbox');
    await title.fill('Quarterly sales');
    await expect(toolbar.getByRole('status')).toHaveText('Draft saved');
    expect((await read()).document.title).toBe('Report draft test');
    await page.reload();
    await expect(title).toHaveValue('Quarterly sales', { timeout: 30_000 });
    const other = await page.context().newPage();
    await other.goto(page.url());
    const second = other.getByTestId('report-toolbar');
    await expect(second.getByRole('textbox')).toHaveValue('Quarterly sales', { timeout: 30_000 });
    await title.fill('Final sales summary');
    await expect(toolbar.getByRole('status')).toHaveText('Draft saved');
    await second.getByRole('textbox').fill('Concurrent changes');
    await expect(second.getByRole('status')).toHaveText('Save failed');
    await expect(second.getByRole('textbox')).toHaveValue('Concurrent changes');
    // Re-reading the server revision must not silently mark a stale local copy as current.
    await other.reload();
    await expect(second.getByRole('status')).toHaveText('Save failed');
    await expect(second.getByRole('textbox')).toHaveValue('Concurrent changes');
    await other.reload();
    await expect(second.getByRole('status')).toHaveText('Save failed');
    await expect(second.getByRole('textbox')).toHaveValue('Concurrent changes');
    await other.close();
    await toolbar.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toolbar.getByRole('heading')).toHaveText('Final sales summary');
    const after = await read();
    expect(after.versions.length).toBe(before.versions.length + 1);
    expect(after.document.title).toBe('Final sales summary');
    await page.reload();
    await expect(toolbar.getByRole('heading')).toHaveText('Final sales summary');
    await expect(toolbar.getByRole('textbox')).toHaveCount(0);
}
