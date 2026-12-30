import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext } from '@playwright/test';

// Opt in with DORY_TEST_SHARE_SERVICE_ORIGIN=http://127.0.0.1:<port> pointing to a disposable Web instance.
// The Desktop server needs its own test profile, separate from the hosted instance.
const service = process.env.DORY_TEST_SHARE_SERVICE_ORIGIN;
test.skip(!service, 'Requires a local Web sharing service.');
test.use({ locale: 'en-US', screenshot: 'off', trace: 'off', video: 'off', actionTimeout: 60_000 });

function loopback(value: string) {
    const url = new URL(value);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.port || url.protocol !== 'http:' || url.href !== url.origin + '/') {
        throw new Error('Desktop sharing tests require an explicit loopback HTTP origin with a port.');
    }
    return url.origin;
}

async function localOnly(context: BrowserContext, origin: string) {
    await context.route(
        url => /^https?:$/.test(url.protocol) && url.origin !== origin,
        route => route.abort(),
    );
}

test('local Desktop authorizes a separate Web account, shares a snapshot and revokes it on archive', async ({ browser, baseURL }) => {
    test.setTimeout(300_000);
    const desktopOrigin = loopback(baseURL!);
    const origin = loopback(service!);
    expect(origin).not.toBe(desktopOrigin);
    const desktop = await browser.newContext({ baseURL: desktopOrigin, serviceWorkers: 'block' });
    const web = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' });
    const visitor = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' });
    let reopened: BrowserContext | undefined;
    try {
        await Promise.all([localOnly(desktop, desktopOrigin), localOnly(web, origin), localOnly(visitor, origin)]);
        const page = await desktop.newPage();
        await page.goto('/');
        await Promise.all([page.waitForResponse('**/api/organization/access', { timeout: 90_000 }), page.getByTestId('start-local-workspace').click()]);
        await expect(page).toHaveURL(/\/[^/]+\/connections$/);
        const workspace = new URL(page.url()).pathname.split('/')[1];
        const result = await page.request.post('/api/actions/execute', {
            data: {
                actionId: 'report.create',
                input: {
                    requestId: randomUUID(),
                    title: 'On this device',
                    body: '## Monthly results\n\nVisible after closing the desktop app.',
                    visuals: [],
                    scope: { connectionIds: [], connectionMode: 'auto' },
                },
            },
        });
        const created = await result.json();
        expect(created.ok, created.message).toBe(true);
        const id = created.data.document.id;
        const reportPath = '/' + workspace + '/reports/' + id;
        await page.goto(reportPath);
        const email = 'desktop-sharing-' + randomUUID() + '@example.test';
        const signup = await web.request.post('/api/auth/sign-up/email', {
            headers: { origin },
            data: { email, name: 'Sharing account', password: 'Example-password-12345' },
            maxRedirects: 0,
        });
        expect(signup.status()).toBe(200);
        const [org] = await (await web.request.get('/api/auth/organization/list', { maxRedirects: 0 })).json();
        const active = await web.request.post('/api/auth/organization/set-active', { headers: { origin }, data: { organizationId: org.id }, maxRedirects: 0 });
        expect(active.status()).toBe(200);
        const external = await web.newPage();
        // Replace only Electron's OS launch bridge. The browser context and both servers use real HTTP and independent cookies.
        await page.exposeFunction('openConsentInBrowser', async (target: string) => {
            const url = new URL(target);
            expect(url.origin).toBe(origin);
            expect(url.pathname).toBe('/report-sharing/authorize');
            await external.goto(target);
        });
        await page.evaluate(() => {
            const bridge = window as Window & { openConsentInBrowser?: (target: string) => Promise<void> };
            Object.defineProperty(window, 'authBridge', { configurable: true, value: { openExternal: bridge.openConsentInBrowser } });
        });
        await page.getByTestId('report-share').click();
        const dialog = page.getByRole('dialog');
        const shareTitle = dialog.getByLabel('Shared title');
        await shareTitle.fill('Desktop snapshot');
        await dialog.getByRole('combobox', { name: 'Sharing service' }).click();
        await page.getByRole('option', { name: 'Self-hosted service' }).click();
        await dialog.getByLabel('Service HTTPS address').fill(origin);
        await dialog.getByRole('button', { name: 'Connect Dory account' }).click();
        const code = await dialog.getByText(/^[A-Z0-9]{8}$/).innerText();
        await expect(external.getByText(email, { exact: false })).toBeVisible();
        await external.getByRole('textbox', { name: /Enter the 8-character code/ }).fill(code);
        await external.getByRole('button', { name: 'Allow sharing' }).click();
        await expect(external.getByRole('status').filter({ hasText: 'Return to Dory Desktop' })).toBeVisible();
        await expect(dialog.getByText(email, { exact: false })).toBeVisible({ timeout: 45_000 });
        await expect(page).toHaveURL(desktopOrigin + reportPath);
        await expect(shareTitle).toHaveValue('Desktop snapshot');
        await dialog.getByRole('combobox', { name: 'Audience' }).click();
        await page.getByRole('option', { name: 'Anyone with the link' }).click();
        await dialog.getByRole('combobox', { name: 'Permissions' }).click();
        await page.getByRole('option', { name: 'Allow downloads' }).click();
        const sent = async () => (await (await web.request.get('/api/report-sharing/sent', { maxRedirects: 0 })).json()).shares;
        expect(await sent()).toHaveLength(0);
        await dialog.getByTestId('report-share-create').click();
        const link = await dialog.getByTestId('report-share-url').inputValue({ timeout: 45_000 });
        expect(new URL(link).origin).toBe(origin);
        expect(await sent()).toHaveLength(1);
        const state = await desktop.storageState();
        await desktop.close();
        const reader = await visitor.newPage();
        expect((await reader.goto(link))?.status()).toBe(200);
        await expect(reader.getByText('Visible after closing the desktop app.', { exact: true })).toBeVisible();
        expect((await visitor.request.get(link + '?download=1', { maxRedirects: 0 })).status()).toBe(200);
        reopened = await browser.newContext({ baseURL: desktopOrigin, storageState: state, serviceWorkers: 'block' });
        await localOnly(reopened, desktopOrigin);
        for (const archived of [true, false]) {
            const update = await reopened.request.patch('/api/work-documents/' + id, { data: { action: 'archive', archived }, maxRedirects: 0 });
            expect(update.status()).toBe(200);
            await expect.poll(async () => (await visitor.request.get(link, { maxRedirects: 0 })).status(), { timeout: 45_000 }).toBe(404);
        }
        expect((await visitor.request.get(link + '?download=1', { maxRedirects: 0 })).status()).toBe(404);
        const settings = await reopened.newPage();
        await settings.goto('/' + workspace + '/settings/sharing');
        await settings.getByRole('button', { name: 'Disconnect', exact: true }).click();
        await expect(settings.getByRole('button', { name: 'Disconnect', exact: true })).toHaveCount(0);
    } finally {
        await Promise.all([desktop.close(), web.close(), visitor.close(), reopened?.close()]);
    }
});
