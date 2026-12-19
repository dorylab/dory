import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDataSources } from './helpers/navigation';

test('GitHub and Drive explain setup problems and retry without starting OAuth', async ({ page, request, context, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await context.route(
        url => url.origin !== origin,
        route => route.abort(),
    );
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
    const model = await execute('knowledge.create', { name: 'connector-setup-' + randomUUID(), connectionIds: [connections[0].connection.id] });
    let github: 'not_configured' | 'unreachable' | 'ready' = 'not_configured';
    let driveError = 'Google Drive desktop OAuth client is not configured.';
    const installUrl = origin + '/mock-github-authorization';
    let starts = 0;
    await context.route(installUrl, route => {
        starts++;
        return route.abort();
    });
    await page.route('**/api/actions/execute', route => {
        const { actionId } = route.request().postDataJSON();
        if (actionId === 'knowledge.getGitHubConnectorSetup') {
            const data = github === 'ready' ? { configured: true, manualOnly: true, installUrl } : { configured: false, manualOnly: true, reason: github, installUrl: null };
            return route.fulfill({ json: { ok: true, data } });
        }
        if (actionId === 'knowledge.resumeDriveAuthorization') {
            return route.fulfill({ json: driveError ? { ok: false, message: driveError } : { ok: true, data: { id: null } } });
        }
        if (actionId === 'knowledge.beginDriveAuthorization') {
            starts++;
            return route.abort();
        }
        return route.continue();
    });
    try {
        await page.goto(`/${organization}/knowledge/${model.id}?tab=sources`);
        const dialog = page.getByRole('dialog');
        const alert = dialog.getByRole('alert');
        const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
        const install = dialog.getByRole('button', { name: 'Install GitHub App' });
        await page.getByRole('button', { name: /^GitHub 0/ }).click();
        await expect(alert).toContainText('GitHub authorization is not configured');
        await expect(install).toHaveCount(0);
        github = 'unreachable';
        await retry.click();
        await expect(alert).toContainText('Cannot reach the GitHub authorization service');
        await expect(install).toHaveCount(0);
        github = 'ready';
        await retry.click();
        await expect(install).toBeEnabled();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);

        const connect = dialog.getByRole('button', { name: 'Connect Google account' });
        await page.getByRole('button', { name: /^Google Drive 0/ }).click();
        await expect(alert).toContainText('GOOGLE_DRIVE_DESKTOP_CLIENT_ID');
        await expect(connect).toHaveCount(0);
        driveError = 'Google Drive web OAuth client is not configured.';
        await retry.click();
        await expect(alert).toContainText('GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET and GOOGLE_DRIVE_REDIRECT_URI');
        await expect(connect).toHaveCount(0);
        driveError = '';
        await retry.click();
        await expect(connect).toBeEnabled();
        await expect(alert).toHaveCount(0);
        expect(starts).toBe(0);
        expect(context.pages()).toHaveLength(1);
    } finally {
        await execute('knowledge.delete', { knowledgeModelId: model.id }, 'knowledge.delete');
    }
});
