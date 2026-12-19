import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDataSources } from './helpers/navigation';

test('Notion verifies a token, requires sharing consent, refreshes page results and edits the saved selection', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    const execute = async (actionId: string, input: Record<string, unknown>, confirmationToken?: string) => {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const result = await response.json();
        expect(result.ok, result.message).toBe(true);
        return result.data;
    };
    const { connections } = await execute('connection.list', {});
    const model = await execute('knowledge.create', { name: 'notion-ui-' + randomUUID(), connectionIds: [connections[0].connection.id] });
    const credential = { id: 'sample', workspaceId: randomUUID(), workspaceName: 'Design team', status: 'active', version: 1 };
    const pages = ['Handbook', 'Team notes'].map(name => {
        const id = randomUUID();
        return { id, name, url: 'https://www.notion.so/' + id.replaceAll('-', '') };
    });
    let verified = false;
    let searches = 0;
    let selected: string[] = [];
    const saves: unknown[] = [];
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        let data: unknown;
        switch (actionId) {
            case 'knowledge.getNotionConnectorSetup':
                data = { configured: true, credentials: verified ? [credential] : [] };
                break;
            case 'knowledge.saveNotionToken':
                if (input.token !== 'test-notion-token') return route.fulfill({ json: { ok: false, message: 'Notion integration token is invalid. Update the token.' } });
                verified = true;
                data = credential;
                break;
            case 'knowledge.listNotionPages': {
                searches++;
                expect(input).toMatchObject({ knowledgeModelId: model.id, credentialId: credential.id, credentialVersion: 1 });
                expect(input).not.toHaveProperty('token');
                const matches = pages.filter(p => p.name.includes(input.search ?? ''));
                const next = matches.length > 1 && !input.after;
                const offset = input.after === 'second-page' ? 1 : 0;
                data = { nodes: matches.slice(offset, offset + 1), pageInfo: { hasNextPage: next, endCursor: next ? 'second-page' : null } };
                break;
            }
            case 'knowledge.saveNotionSelection':
                saves.push(input);
                selected = input.pageIds;
                data = { id: 'notion-connection' };
                break;
            case 'knowledge.listConnectors':
                data = {
                    canWrite: true,
                    canManageLinear: false,
                    canManageNotion: true,
                    connectors: selected.length
                        ? [
                              {
                                  id: 'notion-connection',
                                  provider: 'notion',
                                  displayName: credential.workspaceName,
                                  notionPageCount: selected.length,
                                  notionPageIds: selected,
                                  notionCredentialId: credential.id,
                                  status: 'ready',
                                  configRevision: 2,
                                  lastSyncedAt: new Date().toISOString(),
                                  lastError: null,
                              },
                          ]
                        : [],
                };
                break;
            default:
                return route.continue();
        }
        await route.fulfill({ json: { ok: true, data } });
    });
    try {
        await page.goto(`/${organization}/knowledge/${model.id}?tab=sources`);
        await page.getByRole('button', { name: /^Notion 0/ }).click();
        const dialog = page.getByRole('dialog');
        const token = dialog.getByLabel('Integration token', { exact: true });
        await expect(token).toHaveAttribute('type', 'password');
        await token.fill('wrong');
        await dialog.getByRole('button', { name: 'Verify and save token' }).click();
        await expect(dialog.getByRole('alert')).toContainText(/token/i);
        await token.fill('test-notion-token');
        await dialog.getByRole('button', { name: 'Verify and save token' }).click();
        await expect(dialog.getByText('Design team')).toBeVisible();
        await expect(token).toHaveCount(0);
        await expect(dialog.getByText('Handbook')).toBeVisible();
        const before = searches;
        await dialog.getByRole('button', { name: 'Refresh pages' }).click();
        await expect.poll(() => searches).toBeGreaterThan(before);
        const handbook = dialog.getByRole('checkbox', { name: 'Handbook' });
        const notes = dialog.getByRole('checkbox', { name: 'Team notes' });
        const consent = dialog.getByRole('checkbox', { name: /knowledge base readers/i });
        await handbook.check();
        await expect(notes).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Load more pages' }).click();
        await expect(notes).toBeVisible();
        await expect(handbook).toBeChecked();
        const search = dialog.getByRole('textbox', { name: 'Search pages' });
        await search.fill('Team');
        await search.press('Enter');
        await expect(handbook).toHaveCount(0);
        await expect(notes).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Handbook' })).toBeVisible();
        const connect = dialog.getByRole('button', { name: 'Connect and sync', exact: true });
        await expect(connect).toBeDisabled();
        await consent.check();
        await connect.click();
        await expect(dialog).toHaveCount(0);
        expect(saves).toEqual([{ knowledgeModelId: model.id, credentialId: credential.id, credentialVersion: 1, pageIds: [pages[0].id], sharingConfirmed: true }]);
        await page.getByRole('button', { name: 'Edit sync selection' }).click();
        await expect(handbook).toBeChecked();
        await expect(consent).not.toBeChecked();
        await consent.check();
        await dialog.getByRole('button', { name: 'Load more pages' }).click();
        await notes.check();
        await expect(consent).not.toBeChecked();
        const save = dialog.getByRole('button', { name: 'Save and sync' });
        await expect(save).toBeDisabled();
        await consent.check();
        await save.click();
        await expect(dialog).toHaveCount(0);
        expect(saves[1]).toMatchObject({ editing: { id: 'notion-connection', revision: 2 }, pageIds: pages.map(p => p.id) });
    } finally {
        await execute('knowledge.delete', { knowledgeModelId: model.id }, 'knowledge.delete');
    }
});
