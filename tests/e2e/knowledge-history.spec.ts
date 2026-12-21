import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDataSources } from './helpers/navigation';

test('opens the cited edition, reviews a restore and keeps historical links stable', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto('/');
    await openDataSources(page);
    const org = new URL(page.url()).pathname.split('/')[1];
    async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await page.request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }
    const { connections } = await action<{ connections: Array<{ connection: { id: string } }> }>('connection.list', {});
    const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', {
        name: 'Definition history ' + randomUUID(),
        connectionIds: [connections[0]!.connection.id],
    });
    const scope = { knowledgeModelId };
    try {
        const { id } = await action<{ id: string }>('knowledge.createKnowledgeSource', { ...scope, fileName: 'PR authors.md', contentText: 'Unique authors per day' });
        await action('knowledge.updateKnowledgeSource', { ...scope, id, expectedRevision: 1, contentText: 'Unique authors across the period' });
        const url = '/' + org + '/knowledge/' + knowledgeModelId + '?tab=documents&file=' + id + '&sourceVersion=';
        await page.goto(url + '1');
        const dialog = page.getByRole('dialog', { name: 'Version history' });
        const panel = dialog.getByTestId('knowledge-history-detail');
        await expect(panel).toContainText('Unique authors per day');
        await expect(panel).not.toContainText('Unique authors across the period');
        await expect(panel).toContainText('No SQL example in this version');
        await dialog.getByRole('button', { name: 'Review restoration' }).click();
        await expect(panel).toContainText('Unique authors across the period');
        await dialog.getByRole('button', { name: 'Restore as a new version' }).click();
        await expect(dialog).toBeHidden();
        const versions = await action<{ current: number; versions: { revision: number; restoredFrom: number | null }[] }>('knowledge.listVersions', { ...scope, sourceId: id });
        expect(versions.current).toBe(3);
        expect(versions.versions[0]).toMatchObject({ restoredFrom: 1, revision: 3 });
        await page.goto(url + '2');
        await expect(panel).toContainText('Unique authors across the period');
        await page.goto(url + '999');
        await expect(panel).toContainText('This version is unavailable');
        await expect(panel).not.toContainText('Unique authors per day');
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
    }
});
