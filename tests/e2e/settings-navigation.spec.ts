import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { dismissFirstVisitAlbum } from './helpers/navigation';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });

async function register(request: APIRequestContext, origin: string, name: string) {
    const email = name.toLowerCase() + '-' + randomUUID() + '@example.test';
    const response = await request.post('/api/auth/sign-up/email', { headers: { origin }, data: { name, email, password: 'Settings-test-12345' } });
    expect(response.status(), await response.text()).toBe(200);
    return email;
}

test('avatar and gear open the settings center and preserve manual sidebar and theme controls', async ({ page, baseURL }) => {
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
    await page.getByRole('menuitem', { name: 'Organization settings' }).click();
    await expect(heading('Organization details')).toBeVisible();
    await expect(page).toHaveURL(path + '/settings/organization');
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    const sidebarToggle = page.getByRole('button', { name: 'Toggle Sidebar' });
    await sidebarToggle.click();
    await expect(rail).toHaveAttribute('data-state', 'collapsed');
    const theme = page.getByRole('button', { name: 'Toggle theme' });
    if (await page.locator('html').evaluate(el => el.classList.contains('dark'))) await theme.click();
    await expect(theme.locator('svg.lucide-sun')).toBeVisible();
    await theme.click();
    await expect(theme.locator('svg.lucide-moon')).toBeVisible();
    await theme.click();
    await expect(theme.locator('svg.lucide-sun')).toBeVisible();
    await sidebarToggle.click();
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    const nav = page.getByRole('navigation', { name: 'Settings' });
    const search = page.getByRole('searchbox');
    await search.fill('roles');
    await expect(nav.getByRole('link')).toHaveCount(1);
    await nav.getByRole('link', { name: 'Roles' }).click();
    await expect(heading('Roles')).toBeVisible();
    await page.reload();
    await expect(nav.getByRole('link', { name: 'Roles' })).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(heading('Organization details')).toBeVisible();
    await page.goBack();
    await expect(rail).toHaveAttribute('data-state', 'expanded');
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await page.getByRole('button', { name: 'SettingsOwner' }).press('Enter');
    await page.getByRole('menuitem', { name: 'Organization settings' }).click();
    await expect(heading('Organization details')).toBeVisible();
    await page.goBack();
    await expect(rail).toHaveAttribute('data-state', 'collapsed');
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(heading('Appearance')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const category = page.getByRole('combobox', { name: 'Settings', exact: true });
    await category.click();
    await page.getByRole('option', { name: 'Members' }).click();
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
    await page.goto('/' + access.organization.slug + '/settings/appearance');
    await dismissFirstVisitAlbum(page);
    await expect(page.getByRole('heading', { name: 'Appearance', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Organization details' })).toHaveCount(0);
    await page.locator('[data-slot="sidebar-footer"] [aria-haspopup="menu"]').press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Organization settings' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: /sign in/i })).toBeVisible();
});
