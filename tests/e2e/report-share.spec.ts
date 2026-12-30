import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import Database from 'better-sqlite3';

import { dismissFirstVisitAlbum } from './helpers/navigation';

// Isolated, real users. No sharing, report, auth, or datasource requests are intercepted.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US', actionTimeout: 25_000, video: 'off', trace: 'off', screenshot: 'off' });
test.setTimeout(180_000);

async function signup(request: APIRequestContext, name: string) {
    const email = name.toLowerCase() + '-' + randomUUID() + '@example.test';
    const response = await request.post('/api/auth/sign-up/email', { data: { email, name, password: 'Example-password-12345' } });
    expect(response.status(), await response.text()).toBe(200);
    return email;
}

async function ownerOfReport(page: Page, baseURL: string) {
    const origin = new URL(baseURL).origin;
    await page.context().setExtraHTTPHeaders({ origin });
    await signup(page.request, 'Author');
    const [org] = (await (await page.request.get('/api/auth/organization/list')).json()) as Array<{ id: string; slug: string }>;
    const active = await page.request.post('/api/auth/organization/set-active', { data: { organizationId: org.id } });
    expect(active.status(), await active.text()).toBe(200);
    const access = await page.request.get('/api/organization/access', { headers: { 'x-dory-request-access-ticket': '1' } });
    expect(access.status(), await access.text()).toBe(200);
    async function action(actionId: string, input: unknown) {
        const response = await page.request.post('/api/actions/execute', { data: { actionId, organizationId: org.id, input } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }
    async function openReport(id: string) {
        await page.goto('/' + org.slug + '/reports/' + id);
        await dismissFirstVisitAlbum(page);
        await expect(page.getByTestId('report-share')).toBeVisible({ timeout: 60_000 });
    }
    return { org, action, openReport, origin };
}

test('sharing a filtered report preserves all visible pages, hides customer email, supports HTML download and revocation', async ({ page, browser, baseURL }) => {
    const { action, openReport, origin } = await ownerOfReport(page, baseURL!);
    const directory = await mkdtemp(join(tmpdir(), 'dory-share-'));
    const visitor = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    try {
        const path = join(directory, 'orders.sqlite');
        const sqlite = new Database(path);
        sqlite.exec(`CREATE TABLE orders (order_id INTEGER, period TEXT, email TEXT);
            WITH RECURSIVE series(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM series WHERE i<500)
            INSERT INTO orders SELECT i, CASE WHEN i<=80 THEN 'May' ELSE 'excluded-month' END, 'hidden@example.test' FROM series;`);
        sqlite.close();
        const created = await action('connection.create', { payload: { connection: { type: 'sqlite', engine: 'sqlite', name: 'Private source', database: 'main', path } } });
        const connectionId = created.connection.id;
        const result = await action('query.execute', {
            connectionId,
            database: 'main',
            sql: 'SELECT * FROM orders ORDER BY order_id',
            sessionId: randomUUID(),
            source: 'sql-console',
            limit: 1000,
        });
        const evidenceId = 'artifact_' + result.queryResultSets[0].resultSetId;
        const { document } = await action('report.create', {
            requestId: randomUUID(),
            title: 'Order analysis',
            body: '## Monthly orders\n\nPublic summary.\n\n<DataTable source="orders" />\n\nPrivate memo.',
            visuals: [{ id: 'orders', type: 'table', title: 'Order detail', evidenceId }],
            scope: { connectionMode: 'manual', connectionIds: [connectionId] },
        });
        await openReport(document.id);
        const table = page.locator('figure').filter({ hasText: 'Order detail' }).first();
        await table.getByRole('textbox', { name: 'Filter saved rows' }).fill('May');
        await table.locator('summary').filter({ hasText: 'Columns' }).click();
        await table.getByRole('checkbox', { name: 'email' }).uncheck();
        const order = table.getByRole('columnheader', { name: /order_id/ });
        await order.getByRole('button').click();
        if ((await order.getAttribute('aria-sort')) === 'ascending') await order.getByRole('button').click();
        await expect(order).toHaveAttribute('aria-sort', 'descending');
        await page.getByTestId('report-layout-slides').click();
        const presentation = page.getByTestId('report-slides');
        await expect(presentation).toBeVisible();
        if (!(await table.isVisible())) await presentation.getByRole('button', { name: 'Next slide' }).click();
        await expect(table.locator('tbody td').first()).toHaveText('80');
        await expect(table).not.toContainText(/hidden@example|email|excluded-month/);
        await page.getByTestId('report-share').click();
        const slideDialog = page.getByRole('dialog');
        await slideDialog.getByTestId('report-share-preview').click();
        await expect(slideDialog.locator('iframe').contentFrame().locator('tbody tr')).toHaveCount(80);
        await expect(slideDialog.locator('iframe')).not.toHaveAttribute('srcdoc', /hidden@example|email|excluded-month/);
        await page.keyboard.press('Escape');
        await page.getByTestId('report-layout-slides').click();
        await expect(table.getByRole('textbox', { name: 'Filter saved rows' })).toHaveValue('May');
        await expect(order).toHaveAttribute('aria-sort', 'descending');
        await expect(table.locator('tbody')).not.toContainText('hidden@example');
        await table.getByRole('button', { name: 'Next', exact: true }).click();
        await expect(table).toContainText('2 / 4');
        await page.getByTestId('report-share').click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('combobox', { name: 'Permissions' })).toHaveText('View only');
        await dialog.getByRole('combobox', { name: 'Audience' }).click();
        await page.getByRole('option', { name: 'Anyone with the link' }).click();
        await dialog.getByRole('combobox', { name: 'Permissions' }).click();
        await page.getByRole('option', { name: 'Allow downloads' }).click();
        const content = dialog.getByTestId('report-share-content');
        await content.locator('summary').click();
        await expect(content).toContainText('80 rows');
        await content.getByRole('checkbox', { name: /Private memo/ }).click();
        await dialog.getByTestId('report-share-preview').click();
        const frame = dialog.locator('iframe');
        const excluded = /Private memo|hidden@example|email|excluded-month|SELECT|artifact_|Private source/;
        await expect(frame).not.toHaveAttribute('srcdoc', excluded);
        await expect(frame.contentFrame().locator('tbody tr')).toHaveCount(80);
        await dialog.getByRole('button', { name: 'Back to sharing', exact: true }).click();
        await dialog.getByTestId('report-share-create').click();
        const url = await dialog.getByTestId('report-share-url').inputValue({ timeout: 20_000 });
        expect(new URL(url).origin).toBe(origin);
        const reader = await visitor.newPage();
        const response = await reader.goto(url);
        expect(response?.status()).toBe(200);
        expect(await response!.text()).not.toMatch(excluded);
        await expect(reader.getByText('Public summary.', { exact: true })).toBeVisible();
        await expect(reader.locator('tbody:visible tr')).toHaveCount(25);
        await expect(reader.locator('tbody:visible td').first()).toHaveText('80');
        await reader.locator('input[type=radio]').last().check();
        await expect(reader.locator('tbody:visible tr')).toHaveCount(5);
        const [file] = await Promise.all([reader.waitForEvent('download', { timeout: 15_000 }), reader.locator('button[value="download"]').click()]);
        expect(file.suggestedFilename()).toBe('report.html');
        expect(await file.failure()).toBeNull();
        const download = await visitor.request.get(url + '?download=1');
        expect(download.headers()['content-disposition']).toContain('report.html');
        const html = await download.text();
        expect(html).not.toMatch(excluded);
        expect(html.match(/<td>May<\/td>/g)).toHaveLength(80);
        await dialog.getByRole('button', { name: 'Manage links' }).click();
        await dialog.getByRole('button', { name: 'Get link' }).click();
        await expect(dialog.getByTestId('report-share-url')).toHaveValue(url);
        await dialog.getByText('Manage access and links', { exact: true }).click();
        await dialog.getByRole('checkbox', { name: 'Download' }).uncheck();
        await dialog.getByRole('button', { name: 'Save permissions' }).click();
        await expect.poll(async () => (await visitor.request.get(url + '?download=1')).status()).toBe(404);
        expect((await visitor.request.get(url)).status()).toBe(200);
        await dialog.getByRole('button', { name: 'Rotate and disable old link' }).click();
        await expect.poll(async () => (await visitor.request.get(url)).status()).toBe(404);
        const replacement = await dialog.getByTestId('report-share-url').inputValue();
        expect(replacement).not.toBe(url);
        expect((await visitor.request.get(replacement)).status()).toBe(200);
        await dialog.getByRole('button', { name: 'Revoke', exact: true }).click();
        await expect.poll(async () => (await visitor.request.get(replacement)).status()).toBe(404);
        expect((await visitor.request.get(url + '?download=1')).status()).toBe(404);
    } finally {
        await visitor.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test('a named recipient can read without source access, and archive revokes that access permanently', async ({ page, browser, baseURL }) => {
    const { action, org, openReport, origin } = await ownerOfReport(page, baseURL!);
    const member = await browser.newContext({ baseURL, extraHTTPHeaders: { origin }, storageState: { cookies: [], origins: [] } });
    const visitor = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    try {
        const email = await signup(member.request, 'Recipient');
        const invite = await page.request.post('/api/auth/organization/invite-member', { data: { organizationId: org.id, email, role: 'dataAnalyst' } });
        expect(invite.status(), await invite.text()).toBe(200);
        const accept = await member.request.post('/api/auth/organization/accept-invitation', { data: { invitationId: (await invite.json()).id } });
        expect(accept.status(), await accept.text()).toBe(200);
        const active = await member.request.post('/api/auth/organization/set-active', { data: { organizationId: org.id } });
        expect(active.ok()).toBe(true);
        const { document } = await action('report.create', {
            requestId: randomUUID(),
            title: 'For my team',
            body: 'A private summary.',
            visuals: [],
            scope: { connectionMode: 'auto', connectionIds: [] },
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await openReport(document.id);
        await page.getByTestId('report-share').press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await dialog.getByLabel('Member email').fill(email);
        await dialog.getByRole('combobox', { name: 'Permissions' }).click();
        await page.getByRole('option', { name: 'Questions and downloads' }).click();
        await dialog.getByTestId('report-share-create').click();
        const url = await dialog.getByTestId('report-share-url').inputValue({ timeout: 20_000 });
        const redirected = await visitor.request.get(url, { maxRedirects: 0 });
        expect(redirected.status()).toBe(303);
        expect(redirected.headers().location).toContain('/sign-in');
        expect((await page.request.get(url)).status()).toBe(404);
        const recipient = await member.newPage();
        await recipient.goto(url);
        await expect(recipient.getByText('A private summary.')).toBeVisible();
        expect((await member.request.get(url + '?download=1')).status()).toBe(200);
        const { items } = await (await member.request.get('/api/shared-reader')).json();
        const [report] = items;
        expect(report.title).toBe('For my team');
        expect(report.actions.sort()).toEqual(['ask', 'download']);
        const endpoint = '/api/shared-reader/' + report.id;
        const newWork = () => member.request.post(endpoint, { data: { action: 'work', input: { op: 'new' } } });
        const work = await newWork();
        expect(work.status(), await work.text()).toBe(200);
        expect((await work.json()).source.html).toContain('A private summary.');
        const memberCapabilities = await member.request.patch('/api/work-documents/' + document.id + '/shares?snapshots=1', { data: {} });
        expect(await memberCapabilities.json()).toMatchObject({ internal: true, public: false });
        const directory = await page.request.get('/api/organization/members', { params: { organizationId: org.id, search: email } });
        const memberId = (await directory.json()).members[0].id;
        const downgrade = await page.request.post('/api/auth/organization/update-member-role', { data: { organizationId: org.id, memberId, role: 'viewer' } });
        expect(downgrade.status(), await downgrade.text()).toBe(200);
        const {
            items: [restricted],
        } = await (await member.request.get('/api/shared-reader')).json();
        expect(restricted.actions).toEqual([]);
        expect((await newWork()).status()).toBe(403);
        expect((await member.request.get(url + '?download=1')).status()).toBe(404);
        expect((await member.request.get(url)).status()).toBe(200);
        for (const archived of [true, false]) {
            const result = await page.request.patch('/api/work-documents/' + document.id, { data: { action: 'archive', archived } });
            expect(result.status(), await result.text()).toBe(200);
            expect((await member.request.get(url)).status()).toBe(404);
            expect((await member.request.get('/api/shared-reader/' + report.id)).ok()).toBe(false);
        }
    } finally {
        await member.close();
        await visitor.close();
    }
});
