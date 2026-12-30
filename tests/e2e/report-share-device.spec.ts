import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

// Exercise the hosted protocol in a browser plus two independent cookie-free API contexts.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US', trace: 'off', video: 'off' });
test('a browser authorizes only the requesting sharing client and uploaded snapshots remain revocable', async ({ page, playwright, baseURL }) => {
    test.setTimeout(240_000);
    const origin = new URL(baseURL!).origin;
    const signup = await page.request.post('/api/auth/sign-up/email', {
        headers: { origin },
        data: { email: 'sharing-' + randomUUID() + '@example.test', name: 'Sharing author', password: 'Example-password-12345' },
    });
    expect(signup.status()).toBe(200);
    const [org] = await (await page.request.get('/api/auth/organization/list')).json();
    const active = await page.request.post('/api/auth/organization/set-active', { headers: { origin }, data: { organizationId: org.id } });
    expect(active.status()).toBe(200);
    const device = await playwright.request.newContext({ baseURL });
    const visitor = await playwright.request.newContext({ baseURL });
    try {
        const auth = '/api/report-sharing/auth';
        const verifier = randomBytes(32).toString('base64url');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const code = createHash('sha256').update(challenge).digest('hex').slice(0, 8).toUpperCase();
        const begin = await device.post(auth, { data: { action: 'start', challenge } });
        expect(begin.status()).toBe(200);
        const { id } = await begin.json();
        const poll = (secret: string) => device.post(auth, { data: { action: 'exchange', id, verifier: secret } });
        expect(await (await poll(verifier)).json()).toEqual({ status: 'pending' });
        await page.goto('/report-sharing/authorize?requestId=' + id);
        await expect(page.getByRole('heading', { name: 'Authorize desktop report sharing' })).toBeVisible({ timeout: 60_000 });
        await expect(page.getByRole('combobox', { name: 'Workspace' })).toContainText(org.name);
        await page.getByRole('textbox', { name: /Enter the 8-character code/ }).fill(code);
        await page.getByRole('button', { name: 'Allow sharing' }).click();
        await expect(page.getByRole('status').filter({ hasText: 'Return to Dory Desktop' })).toBeVisible();
        expect((await poll(randomBytes(32).toString('base64url'))).status()).toBe(403);
        const result = await poll(verifier);
        expect(result.status()).toBe(200);
        const { token, remoteOrganizationId } = await result.json();
        expect(remoteOrganizationId).toBe(org.id);
        expect((await poll(verifier)).status()).toBe(410);
        const headers = { Authorization: 'Bearer ' + token };
        const operationId = randomUUID();
        const operation = '/api/report-sharing/operations/' + operationId;
        const snapshot = {
            schemaVersion: 1,
            title: 'May orders',
            version: 2,
            layout: 'document',
            locale: 'en',
            blocks: [{ kind: 'table', title: 'May orders', page: 1, width: 12, columns: ['Order'], rows: Array.from({ length: 80 }, (_, i) => ['MAY-' + (1001 + i)]) }],
        };
        const data = { revision: 3, options: { kind: 'link', actions: ['download'] }, days: 7, snapshot };
        expect((await page.request.put(operation, { data })).status()).toBe(401);
        expect((await device.put(operation, { headers, data: { ...data, html: '<script></script>' } })).status()).toBe(400);
        const uploaded = await device.put(operation, { headers, data });
        expect(uploaded.status()).toBe(201);
        const { shareId, path } = await uploaded.json();
        expect((await (await device.put(operation, { headers, data })).json()).shareId).toBe(shareId);
        expect((await device.put(operation, { headers, data: { ...data, days: 1 } })).status()).toBe(409);
        const report = await visitor.get(path);
        expect(report.status()).toBe(200);
        const download = await visitor.get(path + '?download=1');
        expect(download.status()).toBe(200);
        expect(await download.text()).toContain('MAY-1080');
        expect(await (await device.delete(operation, { headers })).json()).toEqual({ operationId, status: 'revoked' });
        expect((await visitor.get(path)).status()).toBe(404);
        expect((await device.put(operation, { headers, data })).status()).toBe(410);
        expect((await device.post(auth, { headers, data: { action: 'disconnect' } })).status()).toBe(200);
        expect((await device.get(operation, { headers })).status()).toBe(401);
    } finally {
        await device.dispose();
        await visitor.dispose();
    }
});
