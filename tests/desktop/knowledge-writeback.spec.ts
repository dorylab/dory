import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('offline knowledge history retains the winner of concurrent edits and detects stale restore previews', async ({ page, context }) => {
    test.setTimeout(180_000);
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:3217\/)/, route => route.abort());
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    await page.goto('/');
    await Promise.all([page.waitForResponse('**/api/organization/access', { timeout: 90000 }), page.getByTestId('start-local-workspace').click()]);
    await expect(page).toHaveURL(/\/[^/]+\/connections$/);
    async function action(actionId: string, input: Record<string, unknown> = {}, confirmationToken?: string) {
        const response = await page.request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }
    const { connections } = await action('connection.list');
    const connectionId = connections[0].connection.id;
    const { id: knowledgeModelId } = await action('knowledge.create', { name: 'Definition history ' + randomUUID(), connectionIds: [connectionId] });
    try {
        const { id: sourceId } = await action('knowledge.createKnowledgeSource', { knowledgeModelId, connectionId, fileName: 'Authors.md', contentText: 'Count once per day' });
        const scope = { knowledgeModelId, sourceId };
        const edit = { knowledgeModelId, id: sourceId, connectionId };
        const drafts = ['Count once across the entire period', 'Count once per repository'];
        const outcomes = await Promise.all(
            drafts.map(async contentText => {
                const response = await page.request.post('/api/actions/execute', {
                    data: { actionId: 'knowledge.updateKnowledgeSource', input: { ...edit, expectedRevision: 1, contentText } },
                });
                return (await response.json()).ok;
            }),
        );
        expect(outcomes.filter(Boolean)).toHaveLength(1);
        const winner = drafts[outcomes.indexOf(true)];
        expect((await action('knowledge.getVersion', { ...scope, revision: 2 })).contentText).toBe(winner);
        const url = page.url().replace(/connections$/, 'knowledge/' + knowledgeModelId + '?tab=documents&file=' + sourceId + '&sourceVersion=1');
        await page.goto(url);
        const dialog = page.getByRole('dialog', { name: 'Version history' });
        const detail = dialog.getByTestId('knowledge-history-detail');
        await expect(detail).toContainText('Count once per day');
        await dialog.getByRole('button', { name: 'Review restoration' }).click();
        await expect(detail).toContainText(winner);
        await action('knowledge.updateKnowledgeSource', { ...edit, contentText: 'Reviewed by a teammate', expectedRevision: 2 });
        await dialog.getByRole('button', { name: 'Restore as a new version' }).click();
        await expect(detail.getByRole('alert')).toBeVisible();
        expect((await action('knowledge.listVersions', scope)).current).toBe(3);
        await page.reload();
        await dialog.getByRole('button', { name: 'Review restoration' }).click();
        await expect(detail).toContainText('Reviewed by a teammate');
        await dialog.getByRole('button', { name: 'Restore as a new version' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('button', { name: /Version history.*v4/ })).toBeVisible();
        const restored = await action('knowledge.getVersion', { ...scope, revision: 4 });
        expect(restored).toMatchObject({ restoredFrom: 1, contentText: 'Count once per day', sqlExample: null });
        expect((await action('knowledge.getVersion', { ...scope, revision: 2 })).contentText).toBe(winner);
    } finally {
        await action('knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
    }
});
