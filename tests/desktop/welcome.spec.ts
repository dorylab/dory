import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, test as base, type Page } from '@playwright/test';
import en from '../../packages/i18n/src/locales/en.json';
import zh from '../../packages/i18n/src/locales/zh.json';
import es from '../../packages/i18n/src/locales/es.json';
import ja from '../../packages/i18n/src/locales/ja.json';

const anonymousSignIn = '/api/auth/sign-in/anonymous';
const bootstrap = '/api/auth/anonymous/bootstrap';
const recover = '/api/auth/anonymous/recover';
const cloudGuest = { id: 'online', name: 'Guest', email: 'online@anon.getdory.dev', emailVerified: false, isAnonymous: true };
const account = { id: 'account', name: 'Account Owner', email: 'user@example.test', emailVerified: true };
type Cloud = { requests: string[]; external: string[]; unavailable: boolean };

const test = base.extend<{ cloud: Cloud }>({
    cloud: async ({ context }, runTest) => {
        const cloud: Cloud = { requests: [], external: [], unavailable: false };
        // The browser talks only to the desktop server, which proxies account requests to this stub.
        await context.route(/^https?:\/\/(?!127\.0\.0\.1:3217\/)/, route => {
            cloud.external.push(route.request().url());
            return route.abort();
        });
        const server = createServer((req, res) => {
            const cookie = req.headers.cookie ?? '';
            const guestSession = cookie.includes('better-auth.session_token=guest-token.signature');
            const accountSession = cookie.includes('better-auth.session_token=account-token.signature');
            const guestCookie = 'better-auth.session_token=guest-token.signature; HttpOnly; Path=/';
            const post = req.method === 'POST';
            cloud.requests.push(req.url!);
            res.setHeader('content-type', 'application/json');
            if (cookie.includes('dory.local_recovery=') || (req.url !== recover && cookie.includes('dory.anonymous_recovery='))) {
                res.writeHead(400).end('{}');
            } else if (post && req.url === anonymousSignIn) {
                if (cloud.unavailable) return res.writeHead(503).end('{}');
                res.setHeader('set-cookie', guestCookie);
                res.end(JSON.stringify({ token: 'guest-token', user: cloudGuest }));
            } else if (post && req.url === bootstrap && guestSession) {
                res.setHeader('set-cookie', 'dory.anonymous_recovery=online-recovery; HttpOnly; Path=/');
                res.end('{"organizationSlug":"online-cloud"}');
            } else if (post && req.url === recover && cookie.includes('dory.anonymous_recovery=online-recovery')) {
                res.setHeader('set-cookie', guestCookie);
                res.end('{"success":true}');
            } else if (post && req.url === '/api/electron/auth/sign-in/email' && !cookie.includes('better-auth.session_token=')) {
                res.setHeader('set-cookie', 'better-auth.session_token=account-token.signature; HttpOnly; Path=/');
                res.end('{"ok":true}');
            } else if (req.url === '/api/auth/get-session' && (guestSession || accountSession)) {
                const user = guestSession ? cloudGuest : account;
                res.end(JSON.stringify({ user, session: { token: guestSession ? 'guest-token' : 'account-token', userId: user.id, activeOrganizationId: null } }));
            } else if (req.url === '/api/auth/organization/list' && (guestSession || accountSession)) {
                res.end('[]');
            } else if (post && req.url === '/api/auth/sign-out' && (guestSession || accountSession)) {
                res.end('{"success":true}');
            } else {
                res.writeHead(404).end('{}');
            }
        });
        server.listen(3218, '127.0.0.1');
        await once(server, 'listening');
        try {
            await runTest(cloud);
        } finally {
            server.close();
            server.closeAllConnections();
        }
    },
});

async function action(page: Page, actionId: string, input: Record<string, unknown> = {}) {
    const response = await page.request.post('/api/actions/execute', { data: { actionId, input } });
    const body = await response.json();
    expect(body.ok, actionId + ' ' + body.message).toBe(true);
    return body.data;
}

async function start(page: Page) {
    // The sidebar is server-rendered. Wait for the workspace to initialize before interacting with it.
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.getByTestId('start-local-workspace').click()]);
    await expect(page).toHaveURL(/\/[^/]+\/connections$/);
    await expect(page.getByRole('button', { name: 'Local User' })).toBeVisible();
    await expect(page.getByTestId('release-album')).toHaveCount(0);
}

async function signInToAccount(page: Page) {
    const form = page.getByTestId('sign-in-form');
    await form.locator('#email').fill(account.email);
    await form.locator('#password').fill('test-password');
    await Promise.all([page.waitForResponse('**/api/organization/access'), form.getByRole('button', { name: en.Auth.SignIn.Submit, exact: true }).click()]);
    await expect(page).toHaveURL('/desktop-account/connections');
}

test('welcome is localized and sign-in remains optional', async ({ page, context, baseURL }) => {
    for (const [locale, messages] of Object.entries({ en, zh, ja, es })) {
        await context.addCookies([{ name: 'locale', value: locale, url: baseURL! }]);
        await page.goto('/');
        await expect(page).toHaveURL('/welcome');
        await expect(page.getByRole('heading', { name: messages.Welcome.Title })).toBeVisible();
        await expect(page.getByRole('button', { name: messages.Welcome.Start })).toBeVisible();
        await expect(page.getByTestId('sign-in-form')).toHaveCount(0);
    }
    await page.getByRole('link', { name: es.Welcome.SignIn }).click();
    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    await page.getByRole('link', { name: es.Auth.SignIn.BackToWelcome }).click();
    await expect(page).toHaveURL('/welcome');
    expect((await context.cookies()).some(cookie => cookie.name.includes('session_token'))).toBe(false);
});

test('welcome respects reduced motion and keeps both actions visible in a compact window', async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 480, height: 360 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
    await context.addCookies([{ name: 'locale', value: 'es', url: baseURL! }]);
    await page.addInitScript(() => localStorage.setItem('app:font-size', '20px'));
    await page.goto('/welcome');
    const main = page.getByRole('main');
    const animations = () => main.evaluate(element => element.getAnimations({ subtree: true }).length);
    await expect.poll(animations).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(animations).toBe(0);
    await expect(main.getByRole('button', { name: es.Welcome.Start })).toBeInViewport({ ratio: 1 });
    await expect(main.getByRole('link', { name: es.Welcome.SignIn })).toBeInViewport({ ratio: 1 });
});

test('offline startup retries incomplete setup and stays on-device after reconnect and sign-out', async ({ page, cloud }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => sessionStorage.getItem('test:online') === 'yes' }));
    let creations = 0;
    page.on('request', request => {
        if (new URL(request.url()).pathname === anonymousSignIn) creations++;
    });
    await page.route('**/api/auth/anonymous/bootstrap', route => route.fulfill({ status: 503, json: {} }), { times: 2 });
    await page.goto('/');
    await page.getByTestId('start-local-workspace').dblclick();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(en.Welcome.Errors.StartFailed);
    await page.getByTestId('start-local-workspace').click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(en.Welcome.Errors.StartFailed);
    await page.goto('/');
    await start(page);
    expect(cloud.external.filter(url => url.includes('better-auth'))).toEqual([]);
    const home = page.url();
    const { user } = await (await page.request.get('/api/auth/get-session')).json();
    expect(user).toMatchObject({ name: 'Local User', isAnonymous: true });
    expect(cloud.requests).toEqual([]);
    await Promise.all([
        page.waitForResponse('**/api/electron/auth/session'),
        page.evaluate(() => {
            sessionStorage.setItem('test:online', 'yes');
            window.dispatchEvent(new Event('online'));
        }),
    ]);
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.reload()]);
    await expect(page).toHaveURL(home);
    expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(user.id);
    const { connections } = await action(page, 'connection.list');
    const connectionId = connections[0].connection.id;
    await action(page, 'savedQuery.create', { connectionId, title: 'Offline query', sqlText: 'SELECT 42' });
    const { id: knowledgeModelId } = await action(page, 'knowledge.create', { name: 'Offline knowledge', connectionIds: [connectionId] });
    expect((await page.request.get('/api/desktop/app-context')).ok()).toBe(true);
    expect((await page.request.post('/api/mcp/desktop-grant', { data: {} })).ok()).toBe(true);
    await page.goto(home.replace(/connections$/, 'settings/ai'));
    await expect(page.getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
    await expect(page.getByText(en.OrganizationSettings.Ai.DoryAi.LocalUserDescription)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Storage', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Billing', exact: true })).toHaveCount(0);
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.goto(home.replace(/connections$/, connectionId + '/sql-console'))]);
    await page.getByRole('tab', { name: /^Queries$/i }).click();
    await expect(page.getByText('Offline query', { exact: true }).first()).toBeVisible();
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.goto('/')]);
    await expect(page).toHaveURL(home);
    const returns: string[] = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if ([anonymousSignIn, bootstrap, recover].includes(path)) returns.push(path);
    });
    await page.getByRole('button', { name: 'Local User' }).click();
    await page.getByRole('menuitem', { name: en.Auth.SignIn.BackToWelcome }).click();
    await expect(page).toHaveURL('/welcome');
    expect(await (await page.request.get('/api/auth/get-session')).json()).toBeNull();
    await page.reload();
    await expect(page.getByTestId('start-local-workspace')).toHaveText(en.Welcome.Resume);
    await start(page);
    await expect(page).toHaveURL(home);
    expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(user.id);
    expect((await action(page, 'savedQuery.list', { connectionId })).savedQueries[0].sqlText).toBe('SELECT 42');
    expect((await action(page, 'knowledge.get', { knowledgeModelId })).name).toBe('Offline knowledge');
    expect(creations).toBe(1);
    expect(returns).toEqual([recover]);
    expect(cloud.requests).toEqual([]);
});

test('a rejected recovery never switches to workspace creation on retry or reload', async ({ page, context, baseURL }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    await context.addCookies([{ name: 'dory.local_recovery', value: 'expired', url: baseURL! }]);
    await page.goto('/');
    for (const reload of [false, false, true]) {
        if (reload) await page.reload();
        const resume = page.getByRole('button', { name: en.Welcome.Resume });
        await resume.click();
        await expect(page.getByRole('main').getByRole('alert')).toHaveText(en.Welcome.Errors.RecoveryExpired);
        await expect(resume).toBeEnabled();
        await expect(page.getByRole('button', { name: en.Welcome.Start })).toHaveCount(0);
    }
    expect((await context.cookies()).some(cookie => cookie.name.includes('session_token'))).toBe(false);
    await expect(page.getByRole('link', { name: en.Welcome.SignIn })).toBeVisible();
});

test('signing out of an existing account opens sign-in and allows returning to the same account', async ({ page, cloud }) => {
    await page.goto('/welcome');
    await page.getByRole('link', { name: en.Welcome.SignIn }).click();
    const form = page.getByTestId('sign-in-form');
    for (let visit = 0; visit < 2; visit++) {
        await expect(page).toHaveURL('/sign-in');
        await expect(form.getByRole('button', { name: en.Auth.SignIn.LoginWithGithub })).toBeVisible();
        await expect(form.getByRole('button', { name: en.Auth.SignIn.LoginWithGoogle })).toBeVisible();
        await signInToAccount(page);
        if (visit === 0) await page.getByTestId('release-album').getByRole('button', { name: en.ReleaseAlbum.Close, exact: true }).click();
        await page.getByRole('button', { name: account.name }).click();
        await page.getByRole('menuitem', { name: en.AppSidebar.LogOut }).click();
        await expect(page).toHaveURL('/sign-in');
    }
    await form.getByRole('link', { name: en.Auth.SignIn.BackToWelcome }).click();
    await expect(page.getByRole('button', { name: en.Welcome.Start })).toBeVisible();
    expect(cloud.requests.filter(path => [anonymousSignIn, bootstrap, recover].includes(path))).toEqual([]);
});

test('online startup uses one cloud anonymous account and restores its private workspace after signing out', async ({ page, cloud }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/welcome');
    expect(cloud.requests).toEqual([]);
    await start(page);
    const home = page.url();
    await expect(page).toHaveURL('/desktop-online/connections');
    expect(cloud.requests.filter(path => path === anonymousSignIn || path === bootstrap)).toEqual([anonymousSignIn, bootstrap]);
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.reload()]);
    await expect(page).toHaveURL(home);
    await expect(page.getByRole('button', { name: 'Local User' })).toBeVisible();
    expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(cloudGuest.id);
    expect(cloud.requests.filter(path => path === anonymousSignIn)).toHaveLength(1);
    const { connections } = await action(page, 'connection.list');
    const connectionId = connections[0].connection.id;
    const { id: queryId } = await action(page, 'savedQuery.create', { connectionId, title: `Private query ${Date.now()}`, sqlText: 'SELECT 7' });
    await page.getByRole('button', { name: 'Local User' }).click();
    await page.getByRole('menuitem', { name: en.Welcome.SignIn }).click();
    await expect(page.getByText(en.Auth.SignIn.SwitchDescription)).toBeVisible();
    await signInToAccount(page);
    await page.getByTestId('release-album').getByRole('button', { name: en.ReleaseAlbum.Close, exact: true }).click();
    const accountConnections = await action(page, 'connection.list');
    expect(accountConnections.connections.every((item: { connection: { id: string } }) => item.connection.id !== connectionId)).toBe(true);
    await page.getByRole('button', { name: account.name }).click();
    await page.getByRole('menuitem', { name: en.AppSidebar.LogOut }).click();
    await expect(page).toHaveURL('/sign-in');
    await expect(page.getByTestId('sign-in-form')).toBeVisible();
    expect(await (await page.request.get('/api/auth/get-session')).json()).toBeNull();
    await page.getByRole('link', { name: en.Auth.SignIn.BackToWelcome }).click();
    await expect(page).toHaveURL('/welcome');
    await expect(page.getByRole('button', { name: en.Welcome.Resume })).toBeVisible();
    await start(page);
    await expect(page).toHaveURL(home);
    expect((await action(page, 'savedQuery.list', { connectionId })).savedQueries).toContainEqual(expect.objectContaining({ id: queryId, sqlText: 'SELECT 7' }));
    expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(cloudGuest.id);
    expect(cloud.requests.filter(path => [anonymousSignIn, bootstrap, recover].includes(path))).toEqual([anonymousSignIn, bootstrap, recover]);
});

test('an older welcome tab respects a workspace opened and signed out in another tab', async ({ page, context, cloud }) => {
    const stale = await context.newPage();
    await stale.goto('/welcome');
    await expect(stale.getByRole('button', { name: en.Welcome.Start })).toBeEnabled();
    await page.goto('/');
    await start(page);
    const home = page.url();
    await page.getByRole('button', { name: 'Local User' }).click();
    await page.getByRole('menuitem', { name: en.Auth.SignIn.BackToWelcome }).click();
    await expect(page).toHaveURL('/welcome');
    await stale.getByRole('button', { name: en.Welcome.Start }).click();
    await expect(stale.getByRole('button', { name: en.Welcome.Resume })).toBeEnabled();
    await start(stale);
    await expect(stale).toHaveURL(home);
    expect(cloud.requests.filter(path => [anonymousSignIn, bootstrap, recover].includes(path))).toEqual([anonymousSignIn, bootstrap, recover]);
});

test('a cloud Local User signs out to welcome and returns to the same workspace without provisioning again', async ({ page, cloud }) => {
    await page.goto('/');
    await start(page);
    const home = page.url();
    for (let round = 0; round < 2; round++) {
        await page.getByRole('button', { name: 'Local User' }).click();
        await page.getByRole('menuitem', { name: en.Auth.SignIn.BackToWelcome }).click();
        await expect(page).toHaveURL('/welcome');
        await expect(page.getByTestId('start-local-workspace')).toHaveText(en.Welcome.Resume);
        expect(await (await page.request.get('/api/auth/get-session')).json()).toBeNull();
        await start(page);
        await expect(page).toHaveURL(home);
        expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(cloudGuest.id);
    }
    expect(cloud.requests.filter(path => [anonymousSignIn, bootstrap, recover].includes(path))).toEqual([anonymousSignIn, bootstrap, recover, recover]);
});

test('a cloud outage falls back to one local account and never registers it when the service recovers', async ({ page, cloud }) => {
    cloud.unavailable = true;
    await page.goto('/');
    await start(page);
    const home = page.url();
    const { user } = await (await page.request.get('/api/auth/get-session')).json();
    expect(user).toMatchObject({ name: 'Local User', isAnonymous: true });
    expect(user.id).not.toBe(cloudGuest.id);
    expect(cloud.requests).toEqual([anonymousSignIn]);

    cloud.unavailable = false;
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.reload()]);
    await expect(page).toHaveURL(home);
    await page.getByRole('button', { name: 'Local User' }).click();
    await page.getByRole('menuitem', { name: en.Auth.SignIn.BackToWelcome }).click();
    await expect(page.getByTestId('start-local-workspace')).toHaveText(en.Welcome.Resume);
    await start(page);
    await expect(page).toHaveURL(home);
    expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(user.id);
    expect(cloud.requests).toEqual([anonymousSignIn]);
});

test('a legacy cloud guest can retry recovery and keep the original workspace as Local User', async ({ page, context, baseURL }) => {
    let attempts = 0;
    const user = { id: 'legacy', name: 'Guest', isAnonymous: true };
    const cloud = createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/auth/anonymous/recover' && req.headers.cookie?.includes('dory.anonymous_recovery=old')) {
            if (++attempts === 1) return res.writeHead(503).end('{}');
            res.setHeader('set-cookie', 'better-auth.session_token=old-token.signature; HttpOnly; Path=/');
            res.end('{"success":true}');
        } else if (!req.headers.cookie?.includes('old-token')) {
            res.writeHead(401).end('{}');
        } else if (req.url === '/api/auth/anonymous/bootstrap') {
            res.end('{"organizationSlug":"legacy-cloud"}');
        } else if (req.url === '/api/auth/get-session') {
            res.end(JSON.stringify({ user, session: { token: 'old-token', userId: user.id } }));
        } else if (req.url === '/api/auth/organization/list') {
            res.end('[]');
        } else {
            res.writeHead(404).end('{}');
        }
    });
    cloud.listen(3218, '127.0.0.1');
    await once(cloud, 'listening');
    try {
        await context.addCookies([{ name: 'dory.anonymous_recovery', value: 'old', url: baseURL! }]);
        await page.goto('/');
        const resume = page.getByRole('button', { name: en.Welcome.Resume });
        await resume.click();
        await expect(page.getByRole('main').getByRole('alert')).toHaveText(en.Welcome.Errors.StartFailed);
        await resume.click();
        await expect(page).toHaveURL('/desktop-legacy/connections');
        await expect(page.getByRole('button', { name: 'Local User' })).toBeVisible();
        expect((await (await page.request.get('/api/auth/get-session')).json()).user.id).toBe(user.id);
        expect(attempts).toBe(2);
    } finally {
        cloud.close();
        cloud.closeAllConnections();
    }
});
