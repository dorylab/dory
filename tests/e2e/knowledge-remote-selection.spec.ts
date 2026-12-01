import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { openDataSources } from './helpers/navigation';

test('Drive and GitHub select multiple branches per connection and preserve choices through a listing retry', async ({ page, request }) => {
    page.setDefaultTimeout(12_000);
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    const action = async (actionId: string, input: Record<string, unknown>, confirmationToken?: string) => {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const result = await response.json();
        expect(result.ok, result.message).toBe(true);
        return result.data;
    };
    const { connections } = await action('connection.list', {});
    const name = 'selection-' + randomUUID();
    const model = await action('knowledge.create', { name, connectionIds: [connections[0].connection.id] });
    const url = '/' + organization + '/knowledge/' + model.id;
    const folder = { id: 'team', name: 'Team', kind: 'folder' };
    const memo = { id: 'memo.md', name: 'memo.md', kind: 'file' };
    const child = { id: 'draft', name: 'Draft', kind: 'file' };
    let failNext = true;
    const saved: Record<string, unknown>[] = [];
    let authorizations = 0;
    try {
        await page.route('**/api/actions/execute', async route => {
            const { actionId, input } = route.request().postDataJSON();
            let data;
            switch (actionId) {
                case 'knowledge.beginDriveAuthorization':
                    authorizations++;
                    return route.abort();
                case 'knowledge.resumeDriveAuthorization':
                    data = { id: 'saved-session' };
                    break;
                case 'knowledge.listDriveEntries':
                    if (input.folderId === 'team' && failNext) {
                        return route.fulfill({ json: { ok: false, message: 'Temporary listing failure' } });
                    }
                    data = { entries: input.folderId === 'root' ? [folder, memo] : [child] };
                    break;
                case 'knowledge.getGitHubConnectorSetup':
                    data = { configured: true };
                    break;
                case 'knowledge.listGitHubRepositories':
                    data = { repositories: [{ id: '23', fullName: 'team/docs', defaultBranch: 'main', private: true }] };
                    break;
                case 'knowledge.listGitHubEntries':
                    data = { entries: [folder, memo, { ...child, id: 'team/draft.md', name: 'draft.md' }] };
                    break;
                case 'knowledge.createGitHubConnector':
                case 'knowledge.connectDriveFolder':
                    saved.push(input);
                    data = { id: 'connector' };
                    break;
                default:
                    return route.continue();
            }
            return route.fulfill({ json: { ok: true, data } });
        });
        await page.goto(url);
        await page.getByRole('button', { name: 'Knowledge base actions for ' + name, exact: true }).click();
        await page.getByRole('menuitem', { name: 'Connect external sources' }).hover();
        await page.getByRole('menuitem', { name: 'Google Drive' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('button', { name: 'Sync selected items' })).toBeDisabled();
        await dialog.getByRole('checkbox', { name: 'memo.md' }).check();
        await dialog.getByRole('button', { name: 'Team', exact: true }).press('ArrowRight');
        await expect(dialog.getByRole('alert')).toContainText('Temporary listing failure');
        failNext = false;
        await dialog.getByRole('button', { name: 'Retry' }).click();
        await dialog.getByRole('checkbox', { name: 'Team', exact: true }).check();
        await dialog.getByRole('checkbox', { name: 'Draft', exact: true }).press('Space');
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await dialog.getByRole('button', { name: 'Sync selected items' }).click();
        await expect(dialog).toBeHidden();
        expect(authorizations).toBe(0);
        expect(saved[0].syncSelection).toEqual([
            { id: 'memo.md', kind: 'file', include: true, ancestors: [''] },
            { id: 'team', kind: 'folder', include: true, ancestors: [''] },
            { id: 'draft', kind: 'file', include: false, ancestors: ['', 'team'] },
        ]);
        await page.goto(url + '?tab=sources&githubInstallationId=123&githubConnectionState=test-selection-state-12345');
        await dialog.getByRole('combobox').click();
        await page.getByRole('option', { name: /team\/docs/ }).click();
        await dialog.getByRole('checkbox', { name: 'Team', exact: true }).check();
        await dialog.getByRole('checkbox', { name: 'memo.md' }).check();
        await dialog.getByRole('button', { name: /connect and sync/i }).click();
        await expect(dialog).toBeHidden();
        expect(saved).toHaveLength(2);
        expect(saved[1].syncSelection).toEqual([
            { id: 'team', kind: 'folder', include: true, ancestors: [''] },
            { id: 'memo.md', kind: 'file', include: true, ancestors: [''] },
        ]);
    } finally {
        await action('knowledge.delete', { knowledgeModelId: model.id }, 'knowledge.delete');
    }
});
