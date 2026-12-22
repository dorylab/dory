import { expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function exerciseWorkWritePermissions(page: Page) {
    page.setDefaultTimeout(20000);
    const slug = new URL(page.url()).pathname.split('/')[1];
    const policy = '/api/organization/ai-providers/write-policy';
    const { organizationId, writable, allowFull } = await (await page.request.get(policy)).json();
    expect(organizationId).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), 'work-permissions-'));
    const path = join(dir, 'work.sqlite');
    writeFileSync(path, '');
    let connectionId: string | undefined;
    try {
        await page.request.patch(policy, { data: { organizationId, writable: false, allowFull: false } });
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
        const selector = page.getByRole('combobox', { name: 'Work AI database access' });
        await expect(selector).toBeEnabled({ timeout: 30000 });
        await selector.click();
        await page.getByRole('option', { name: 'Read and write' }).click();
        const allow = page.getByRole('switch', { name: /Allow full access/ });
        await allow.click();
        await expect(allow).toBeChecked();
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
            const loaded = url.endsWith('/chatbot') ? page.waitForResponse(r => r.url().includes('/api/chat/session/')) : null;
            await page.goto(url);
            await loaded;
            const control = page.getByTestId('agent-composer').getByRole('combobox', { name: /AI permissions/ });
            await expect(control).toBeEnabled({ timeout: 25000 });
            await control.click();
            await page.getByRole('option', { name: /Full access/ }).click();
            await expect(control).toContainText('Full access');
            if (loaded) {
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
                                    connection: 'Review SQLite',
                                    database: 'main',
                                    status: approved ? 'success' : 'pending',
                                    steps: [
                                        {
                                            kind: 'insert',
                                            table: 'customers',
                                            sql: 'INSERT INTO customers VALUES (?)',
                                            params: [12],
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
                const card = page.getByTestId('work-write-batch');
                await expect(card).toContainText('Estimated rows · 100');
                await card.getByText(/Insert customers/).click();
                await expect(card.locator('pre')).toContainText('[12]');
                await card.getByRole('button', { name: /Approve/ }).click();
                await expect(card).toContainText('Completed');
                await card.locator('summary').first().click();
                await expect(card).toContainText('Affected rows · 100');
                await page.unroute('**/api/chat/work-writes');
            }
        }
        await page.request.patch(policy, { data: { organizationId, writable: false, allowFull: false } });
        expect((await status(id)).mode).toBe('read');
        await page.request.patch(policy, { data: { organizationId, writable: true, allowFull: true } });
        expect((await status(id)).mode).toBe('read');
    } finally {
        await page.request.patch(policy, { data: { organizationId, writable, allowFull } });
        if (connectionId) await page.request.post('/api/actions/execute', { data: { actionId: 'connection.delete', input: { connectionId } } });
        rmSync(dir, { recursive: true, force: true });
    }
}
