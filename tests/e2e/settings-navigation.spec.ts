import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { Client } from 'pg';
import { dismissFirstVisitAlbum } from './helpers/navigation';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });

async function register(request: APIRequestContext, origin: string, name: string) {
    const email = name.toLowerCase() + '-' + randomUUID() + '@example.test';
    const response = await request.post('/api/auth/sign-up/email', { headers: { origin }, data: { name, email, password: 'Settings-test-12345' } });
    expect(response.status(), await response.text()).toBe(200);
    return email;
}

test('settings use a single history entry and keep deep links for each panel', async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await register(page.request, origin, 'SettingsOwner');
    const [org] = await (await page.request.get('/api/auth/organization/list')).json();
    const active = await page.request.post('/api/auth/organization/set-active', { headers: { origin }, data: { organizationId: org.id } });
    expect(active.ok(), await active.text()).toBeTruthy();
    const source = '/' + org.slug + '/connections?source=settings-test';
    await page.goto(source);
    await dismissFirstVisitAlbum(page);
    const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
    const settingsLink = page.getByRole('link', { name: 'Settings', exact: true });
    await settingsLink.click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const nav = page.getByRole('navigation', { name: 'Settings' });
    await expect(settings).toBeVisible();
    await expect(heading('Appearance')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'General', exact: true })).toBeVisible();
    const links = await nav.getByRole('link').allTextContents();
    expect(links.filter(label => label !== 'Billing')).toEqual([
        'Profile',
        'Appearance',
        'Editor',
        'Data & Results',
        'Keyboard Shortcuts',
        'General',
        'AI Providers',
        'Storage',
        'MCP Server',
        'Skills',
        'External MCP',
        'CLI',
        'About',
    ]);
    if (links.includes('Billing')) expect(links.slice(-2)).toEqual(['Billing', 'About']);
    const search = settings.getByRole('searchbox');
    await search.fill('roles');
    await expect(nav.getByRole('link', { name: 'Roles', exact: true })).toBeVisible();
    await search.fill('short');
    await expect(nav.getByRole('link')).toHaveCount(1);
    await nav.getByRole('link', { name: 'Keyboard Shortcuts' }).click();
    await expect(heading('Keyboard Shortcuts')).toBeVisible();
    await expect(settings.getByText('Toggle sidebar')).toBeVisible();
    await search.clear();
    await nav.getByRole('link', { name: 'Profile', exact: true }).click();
    await expect(settings.getByText('SettingsOwner', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(page).toHaveURL(source);
    await expect(settingsLink).toBeFocused();
    await page.goForward();
    await expect(settings).toBeVisible();
    await expect(heading('Profile')).toBeVisible();
    await expect(page).toHaveURL('/' + org.slug + '/settings/profile');
    await page.reload();
    await expect(settings).toHaveCount(0);
    await expect(heading('Profile')).toBeVisible();
    await nav.getByRole('link', { name: 'Keyboard Shortcuts' }).click();
    await expect(heading('Keyboard Shortcuts')).toBeVisible();
    await expect(settings).toHaveCount(0);
    await page.goBack();
    await expect(heading('Profile')).toBeVisible();
});

test('workspace header previews organizations and settings preserve manual sidebar and theme controls', async ({ page, baseURL }) => {
    await register(page.request, new URL(baseURL!).origin, 'SettingsOwner');
    const [org] = await (await page.request.get('/api/auth/organization/list')).json();
    const active = await page.request.post('/api/auth/organization/set-active', { headers: { origin: new URL(baseURL!).origin }, data: { organizationId: org.id } });
    expect(active.ok(), await active.text()).toBeTruthy();
    const path = '/' + org.slug;
    const rail = page.locator('[data-slot="sidebar"][data-state]');
    const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
    await page.goto(path + '/connections');
    await dismissFirstVisitAlbum(page);
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    await page.getByRole('button', { name: 'SettingsOwner' }).press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Team settings' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Teams' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'SettingsOwner' })).toBeFocused();
    const switcher = page.getByRole('button', { name: 'Teams', exact: true });
    await expect(switcher).toBeEnabled();
    await expect(switcher).toHaveText(org.name);
    await expect(switcher.locator('svg').first()).toHaveCSS('width', '28px');
    await switcher.press('Enter');
    const team = page.getByRole('option', { name: org.name, exact: true });
    await expect(team).toBeVisible();
    await expect(team.getByText('Hobby', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Search teams' }).press('ArrowDown');
    await expect(team).toHaveAttribute('aria-selected', 'true');
    await expect(team).toHaveAttribute('aria-current', 'true');
    await page.getByRole('combobox', { name: 'Search teams' }).press('ArrowRight');
    const sources = page.getByRole('region', { name: 'Data Sources' });
    await expect(sources).toBeFocused();
    const separator = page
        .getByRole('dialog', { name: 'Teams' })
        .locator(':scope > div')
        .filter({ has: page.getByRole('combobox', { name: 'Search teams' }) })
        .getByRole('separator');
    const dividerBounds = await separator.boundingBox();
    const sourceBounds = await sources.boundingBox();
    expect(dividerBounds!.x + dividerBounds!.width).toBeLessThanOrEqual(sourceBounds!.x + 1);
    await page.keyboard.press('Escape');
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const nav = page.getByRole('navigation', { name: 'Settings' });
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await nav.getByRole('link', { name: 'General', exact: true }).click();
    await expect(heading('General')).toBeVisible();
    await expect(page).toHaveURL(path + '/settings/organization');
    await settings.getByRole('button', { name: 'Open as page' }).click();
    await expect(settings).toHaveCount(0);
    await expect(heading('General')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(org.name);
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    const sidebarToggle = page.getByRole('button', { name: 'Toggle Sidebar' });
    await sidebarToggle.click();
    await expect(rail).toHaveAttribute('data-state', 'collapsed');
    await expect(switcher.locator('svg').first()).toBeInViewport({ ratio: 1 });
    await sidebarToggle.click();
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    await page.getByRole('link', { name: 'Roles', exact: true }).click();
    await expect(heading('Roles')).toBeVisible();
    await expect(settings).toHaveCount(0);
    await page.reload();
    await expect(nav.getByRole('link', { name: 'General' })).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(heading('General')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(path + '/connections');
    await expect(switcher).toBeEnabled();
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await expect(rail).toHaveAttribute('data-state', 'collapsed');
    await switcher.press('Enter');
    await team.hover();
    await expect(page.getByRole('region', { name: 'Data Sources' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rail).toHaveAttribute('data-state', 'collapsed');
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(heading('Appearance')).toBeVisible();
    const mode = page.getByRole('combobox').filter({ hasText: /^(System|Dark|Light)$/ });
    await mode.click();
    await page.getByRole('option', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await mode.click();
    await page.getByRole('option', { name: 'Light', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await page.setViewportSize({ width: 390, height: 844 });
    const category = page.getByRole('combobox', { name: 'Settings', exact: true });
    await category.click();
    await page.getByRole('option', { name: 'General', exact: true }).click();
    await expect(settings.getByRole('heading', { name: 'General' })).toBeVisible();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page).toHaveURL(path + '/connections');
    await Promise.all([page.waitForResponse('**/api/organization/access'), page.goto(path + '/settings/appearance')]);
    await sidebarToggle.click();
    await switcher.click();
    const mobileSearch = page.getByRole('combobox', { name: 'Search teams' });
    await expect(mobileSearch).not.toBeFocused();
    await page.getByRole('button', { name: 'Show data sources for ' + org.name }).click();
    await expect(page.getByRole('region', { name: 'Data Sources' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Teams' })).toBeHidden();
    await page.getByRole('dialog', { name: 'Sidebar' }).getByRole('button', { name: 'Toggle Sidebar' }).click();
    await category.click();
    await page.getByRole('option', { name: 'General' }).click();
    await page.getByRole('link', { name: 'Members', exact: true }).click();
    await expect(heading('Members')).toBeVisible();
    const addMember = page.getByRole('button', { name: 'Add Member', exact: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await addMember.click();
    const dialog = page.getByRole('dialog', { name: 'Add Member' });
    await dialog.getByRole('textbox', { name: 'Email address' }).fill('draft@example.test');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(addMember).toBeFocused();
    await addMember.click();
    await expect(dialog.getByRole('textbox', { name: 'Email address' })).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('create a team from filtered results and enter it as its owner', async ({ page, baseURL }) => {
    await register(page.request, new URL(baseURL!).origin, 'TeamFounder');
    const [personal] = await (await page.request.get('/api/auth/organization/list')).json();
    expect(personal.name).toBe('TeamFounder’s Team');
    const active = await page.request.post('/api/auth/organization/set-active', {
        headers: { origin: new URL(baseURL!).origin },
        data: { organizationId: personal.id },
    });
    expect(active.ok()).toBeTruthy();
    await page.goto('/' + personal.slug + '/connections');
    await dismissFirstVisitAlbum(page);
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    const search = page.getByRole('combobox', { name: 'Search teams' });
    await expect(search).toBeFocused();
    const hint = page.getByText('Teams you create or join will appear here.');
    await expect(hint).toBeVisible();
    const create = page.getByRole('button', { name: 'Create Team', exact: true });
    const modal = page.getByRole('dialog', { name: 'Create Team', exact: true });
    await create.click();
    await expect(modal.getByRole('textbox', { name: 'Team name' })).toBeFocused();
    await expect(page).toHaveURL('/' + personal.slug + '/connections');
    await modal.getByRole('textbox').fill('Draft');
    await modal.getByRole('button', { name: 'Cancel' }).click();
    const switcher = page.getByRole('button', { name: 'Teams', exact: true });
    await expect(switcher).toBeFocused();
    await switcher.click();
    await search.fill('no match');
    await expect(hint).toBeHidden();
    await expect(page.getByRole('option', { name: personal.name, exact: true })).toHaveCount(0);
    await create.click();
    await expect(modal.getByRole('textbox')).toHaveValue('');
    await modal.getByRole('textbox', { name: 'Team name' }).fill('产品分析');
    await modal.getByRole('button', { name: 'Create Team' }).click();
    await expect(page).toHaveURL(/\/team-[a-f0-9]{8}(?:\/|$)/);
    const { data: { access } } = await (await page.request.get('/api/organization/access')).json();
    expect(access.organization.name).toBe('产品分析');
    expect(access.role).toBe('owner');
    const teams = await (await page.request.get('/api/auth/organization/list')).json();
    expect(teams).toEqual(expect.arrayContaining([expect.objectContaining({ id: personal.id, name: personal.name, slug: personal.slug })]));
    await switcher.click();
    await search.fill(personal.name);
    await expect(page.getByRole('option', { name: personal.name, exact: true })).toBeVisible();
    await expect(hint).toBeHidden();
});

test('each team displays its own subscription before and after switching', async ({ page, baseURL }) => {
    test.skip(!process.env.RBAC_TEST_POSTGRES_URL, 'Requires a test billing database.');
    const origin = new URL(baseURL!).origin;
    await register(page.request, origin, 'PlanOwner');
    const [pro] = await (await page.request.get('/api/auth/organization/list')).json();
    const created = await page.request.post('/api/organizations/create', {
        headers: { origin },
        data: { name: 'Design team', slug: 'design-' + randomUUID() },
    });
    expect(created.ok(), await created.text()).toBeTruthy();
    const hobby = await created.json();
    const db = new Client({ connectionString: process.env.RBAC_TEST_POSTGRES_URL });
    await db.connect();
    const subscriptionId = randomUUID();
    try {
        await db.query("insert into subscription (id, plan, reference_id, status) values ($1, 'pro', $2, 'trialing')", [subscriptionId, pro.id]);
        await page.goto('/' + hobby.slug + '/connections');
        await dismissFirstVisitAlbum(page);
        const switcher = page.getByRole('button', { name: 'Teams', exact: true });
        await expect(switcher).toHaveText(hobby.name);
        await switcher.click();
        const proRow = page.getByRole('option', { name: pro.name, exact: true });
        const hobbyRow = page.getByRole('option', { name: hobby.name, exact: true });
        await expect(proRow.getByText('Pro', { exact: true })).toBeVisible();
        await expect(hobbyRow.getByText('Hobby', { exact: true })).toBeVisible();
        await proRow.hover();
        await expect(proRow).toHaveAttribute('aria-selected', 'true');
        await expect(hobbyRow).toHaveAttribute('aria-current', 'true');
        await expect(hobbyRow).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await page.getByRole('combobox', { name: 'Search teams' }).press('Enter');
        await expect(switcher).toHaveText(pro.name);
        await switcher.click();
        await expect(proRow).toHaveAttribute('aria-current', 'true');
        await expect(hobbyRow.getByText('Hobby', { exact: true })).toBeVisible();
    } finally {
        await db.query('delete from subscription where id = $1', [subscriptionId]);
        await db.end();
    }
});

test('Member and Viewer can reach leave but cannot open role management', async ({ page, playwright, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const owner = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin } });
    try {
        await register(owner, origin, 'DirectoryOwner');
        const email = await register(page.request, origin, 'DirectoryMember');
        const [org] = await (await owner.get('/api/auth/organization/list')).json();
        const command = async (request: APIRequestContext, op: string, data: Record<string, unknown>) => {
            const response = await request.post('/api/auth/organization/' + op, { headers: { origin }, data: { organizationId: org.id, ...data } });
            expect(response.ok(), await response.text()).toBeTruthy();
            return response.json();
        };
        await command(owner, 'set-active', {});
        const invite = await command(owner, 'invite-member', { email, role: 'member' });
        await command(page.request, 'accept-invitation', { invitationId: invite.id });
        await command(page.request, 'set-active', {});
        const { members } = await (await owner.get('/api/organization/members', { params: { organizationId: org.id, search: email } })).json();
        for (const role of ['member', 'viewer']) {
            if (role === 'viewer') await command(owner, 'update-member-role', { memberId: members[0].id, role });
            await page.goto('/' + org.slug + '/settings/roles');
            if (role === 'member') await dismissFirstVisitAlbum(page);
            await expect(page.getByText('You don’t have access to this setting.')).toBeVisible();
            await expect(page.getByRole('link', { name: 'Roles' })).toHaveCount(0);
            await page.getByRole('link', { name: 'Members' }).click();
            await expect(page.getByRole('button', { name: /leave/i })).toBeVisible();
            await expect(page.getByRole('tab', { name: 'All Members' })).toHaveAttribute('aria-selected', 'true');
            await expect(page.getByRole('tab', { name: 'Pending invitations' })).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Add Member' })).toHaveCount(0);
        }
        // A viewer can change personal settings even when the underlying page is restricted.
        await page.goto('/' + org.slug + '/connections');
        const unavailable = page.getByText('You don’t have access to this feature.');
        await expect(unavailable).toBeVisible();
        await page.getByRole('link', { name: 'Settings', exact: true }).click();
        const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
        await expect(settings.getByRole('heading', { name: 'Appearance' })).toBeVisible();
        await expect(unavailable).toBeVisible();
        await expect(settings.getByRole('link', { name: 'AI Providers' })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(settings).toHaveCount(0);
        await expect(unavailable).toBeVisible();
    } finally {
        await owner.dispose();
    }
});

test('anonymous users can open appearance and have no organization menu entry', async ({ page, baseURL }) => {
    const headers = { origin: new URL(baseURL!).origin };
    expect((await page.request.post('/api/auth/sign-in/anonymous', { headers, data: {} })).ok()).toBeTruthy();
    const result = await page.request.post('/api/auth/anonymous/bootstrap', { headers, data: {} });
    expect(result.ok()).toBeTruthy();
    const {
        data: { access },
    } = await (await page.request.get('/api/organization/access')).json();
    const hydrationErrors: string[] = [];
    page.on('pageerror', error => {
        if (/hydration|server rendered/i.test(error.message)) hydrationErrors.push(error.message);
    });
    await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    await page.goto('/' + access.organization.slug + '/settings/appearance');
    await dismissFirstVisitAlbum(page);
    await expect(page.getByRole('heading', { name: 'Appearance', level: 1 })).toBeVisible();
    await expect(page.getByRole('combobox').filter({ hasText: 'Dark' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'General', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Create Team' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    for (const path of ['/api/organizations/create', '/api/auth/organization/create']) {
        const denied = await page.request.post(path, { headers, data: { name: 'Another team', slug: 'guest-' + randomUUID() } });
        expect(denied.status()).toBe(403);
    }
    await page.locator('[data-slot="sidebar-footer"] [aria-haspopup="menu"]').press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Teams' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: /sign in/i })).toBeVisible();
    expect(hydrationErrors).toEqual([]);
});
