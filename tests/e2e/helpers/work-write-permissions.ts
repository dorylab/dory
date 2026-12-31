import { expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function exerciseWorkWritePermissions(page: Page) {
    page.setDefaultTimeout(20000);
    const slug = new URL(page.url()).pathname.split('/')[1];
    const { organizationId } = (await (await page.request.get('/api/organization/access')).json()).data.access;
    expect(organizationId).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), 'work-permissions-'));
    const path = join(dir, 'work.sqlite');
    writeFileSync(path, '');
    let connectionId: string | undefined;
    try {
        const created = await (
            await page.request.post('/api/actions/execute', {
                data: {
                    actionId: 'connection.create',
                    input: {
                        payload: {
                            connection: {
                                type: 'sqlite',
                                engine: 'sqlite',
                                name: 'Work ' + Date.now(),
                                host: null,
                                port: null,
                                database: 'main',
                                path,
                                status: 'Connected',
                                environment: 'test',
                                tags: 'blue',
                            },
                            identities: [],
                            ssh: null,
                        },
                    },
                },
            })
        ).json();
        expect(created.ok, created.message).toBe(true);
        connectionId = created.data.connection.id;
        await page.goto(`/${slug}/settings/ai`);
        await expect(page.getByRole('heading', { name: 'AI Providers', exact: true })).toBeVisible();
        await expect(page.getByText('Work AI database access')).toHaveCount(0);
        await expect(page.getByRole('switch', { name: /Allow full access/ })).toHaveCount(0);
        const session = async () => (await (await page.request.post('/api/chat/sessions', { data: { connectionId, activeDatabase: 'main' } })).json()).data.session.id;
        const status = async (sessionId: string, data: object = { action: 'status', scope: { connectionIds: [connectionId] } }) => {
            const response = await page.request.post('/api/chat/work-writes', { headers: { 'x-dory-organization-id': organizationId }, data: { sessionId, ...data } });
            expect(response.status()).toBe(200);
            return response.json();
        };
        const id = await session();
        const state = await status(id);
        expect(state, state.restricted).toMatchObject({ mode: 'ask', allowFull: true });
        expect((await status(id, { action: 'mode', choice: { mode: 'full', targets: state.targets, policyRevision: state.policyRevision } })).mode).toBe('full');
        expect((await status(id)).mode).toBe('full');
        expect((await status(await session())).mode).toBe('ask');
        for (const url of [`/${slug}/work?sources=${connectionId}&connectionMode=manual&knowledgeMode=none`, `/${slug}/${connectionId}/chatbot`]) {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            const control = page.getByTestId('agent-composer').getByRole('combobox', { name: /AI permissions/ });
            await expect(control).toBeEnabled({ timeout: 25000 });
            await control.click();
            const menu = page.getByRole('listbox');
            await expect(menu.getByRole('option')).toHaveCount(3);
            await expect(menu.getByRole('option', { selected: true })).toContainText('Ask before writing');
            await expect(menu.getByRole('option', { name: /Full access/ })).toContainText('without asking');
            await page.keyboard.press('Escape');
            await expect(control).toBeFocused();
            await control.click();
            await page.getByRole('option', { name: /Read only/ }).click();
            await expect(control).toContainText('Read only');
            await control.click();
            await page.getByRole('option', { name: /Ask before writing/ }).click();
            await expect(control).toContainText('Ask before writing');
            await control.click();
            await page.getByRole('option', { name: /Full access/ }).click();
            await expect(control).toContainText('Full access');
            const composer = page.getByTestId('agent-composer');
            const actions = url.endsWith('/chatbot') ? ['Add', 'Send'] : ['Add', 'AI model', 'Send'];
            const buttons = actions.map(name => composer.getByRole('button', { name, exact: true }));
            const boxes = await Promise.all([control, ...buttons].map(item => item.boundingBox()));
            const centers = boxes.map(box => box!.y + box!.height / 2);
            expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
            expect(new Set(boxes.map(box => box!.height)).size).toBe(1);
            if (url.endsWith('/chatbot')) {
                let approved = false;
                await page.route('**/api/chat/work-writes', async route => {
                    const body = route.request().postDataJSON();
                    if (body.action === 'decide') {
                        expect(Object.keys(body).sort()).toEqual(['action', 'approve', 'id', 'sessionId']);
                        approved = body.approve;
                    }
                    await route.fulfill({
                        json: {
                            ...state,
                            mode: 'ask',
                            batches: [
                                {
                                    id: 'a',
                                    requestId: 'review',
                                    connection: 'Review SQLite',
                                    database: 'main',
                                    status: approved ? 'success' : 'pending',
                                    steps: [
                                        {
                                            kind: 'insert',
                                            table: 'customers',
                                            sql: 'INSERT INTO customers VALUES (?)',
                                            params: approved ? [] : [12],
                                            paramLabels: ['id'],
                                            estimate: 100,
                                            ...(approved ? { status: 'success', affected: 100 } : {}),
                                        },
                                    ],
                                },
                            ],
                        },
                    });
                });
                await page.reload();
                const card = page.getByRole('log').getByTestId('work-write-batch');
                await expect(composer.getByTestId('work-write-batch')).toHaveCount(0);
                await expect(card).toContainText('Estimated rows · 100');
                await expect(card).toContainText('Insert into customers');
                await expect(card).toContainText('id = 12');
                await expect(card.getByTestId('trace-sql')).toBeVisible();
                await card.getByRole('button', { name: 'Approve & Run' }).click();
                const summary = card.getByRole('button', { name: 'Inserted 100 rows into customers' });
                await expect(summary).toHaveAttribute('aria-expanded', 'false');
                await expect(card.getByTestId('trace-sql')).not.toBeVisible();
                await expect(card).not.toContainText('Affected rows');
                await summary.press('Enter');
                await expect(card.getByTestId('trace-sql')).toContainText('INSERT INTO customers VALUES (?)');
                await expect(card.locator('details')).toHaveCount(0);
                await expect(card).not.toContainText('id = 12');
                await page.unroute('**/api/chat/work-writes');
            }
        }
        const full = await status(id);
        expect(full.mode).toBe('full');
        await status(id, { action: 'mode', choice: { mode: 'read' }, revision: full.revision });
        expect((await status(id)).mode).toBe('read');
    } finally {
        try {
            if (connectionId) {
                const removed = await page.request.post('/api/actions/execute', {
                    data: { actionId: 'connection.delete', confirmationToken: 'connection.delete', input: { id: connectionId } },
                });
                expect((await removed.json()).ok).toBe(true);
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
}
