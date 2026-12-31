import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkProject } from '@dory/shared/types/work-project';
import { expect, type Locator, type Page } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';
import { mockWorkbenchApis } from './helpers/workbench';

const stamp = '2026-12-12T12:00:00.000Z';
const button = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true });

async function setup(page: Page, { receipt = { read: false }, paged = false, failOnce = false, pageReady = Promise.resolve() } = {}) {
    await mockWorkbenchApis(page);
    const projects: WorkProject[] = ['Sales', 'Returns', 'Inventory', 'Finance', 'Marketing', 'Operations', 'Support'].map(name => ({
        id: name.toLowerCase(),
        name,
        instructions: '',
        revision: 1,
        createdAt: stamp,
        updatedAt: stamp,
        pinnedAt: null,
        connectionIds: [],
        databasesByConnection: {},
        knowledgeModelIds: ['metrics'],
    }));
    const works = [...projects, null].flatMap(project =>
        Array.from(
            { length: 7 },
            (_, i): AgentWorkSummary => ({
                id: `${project?.id ?? 'general'}-${i + 1}`,
                projectId: project?.id ?? null,
                title: `${project?.name ?? 'General'} review ${i + 1}`,
                titlePending: false,
                status: 'completed',
                updatedAt: stamp,
                pinnedAt: null,
                counts: { report: 0, chart: 0, result: 0 },
                outputs: [],
            }),
        ),
    );
    works[0].unreadRequestId = 'sales-answer';
    works[1].needsInput = 'approval';
    works[1].status = 'partial';
    const sessions = works.map(({ id, projectId, title }) => ({ id, projectId, title, type: 'global', scope: { connectionIds: [], knowledgeModelIds: ['metrics'] } }));
    const models = [{ id: 'metrics', name: 'Metrics', connectionIds: [] }];
    const cursors: string[] = [];
    const records = (items: AgentWorkSummary[]) => ({ works: items, sessions: sessions.filter(session => items.some(item => item.id === session.id)) });
    const recents = (items: AgentWorkSummary[], nextCursor: string | null) => ({ recentIds: items.map(item => item.id), nextCursor });
    await page.route('**/api/data-agent', route => {
        if (receipt.read) delete works[0].unreadRequestId;
        if (paged) {
            const initial = works.filter((item, index) => item.projectId || item.pinnedAt || index < 20);
            return route.fulfill({ json: { projects, connections: [], models, ...records(initial), ...recents(works.slice(0, 20), 'page/2+') } });
        }
        return route.fulfill({ json: { projects, sessions, works, connections: [], models } });
    });
    await page.route(/\/api\/data-agent\?view=(recents|session|search)&/, async route => {
        expect(route.request().method()).toBe('GET');
        const params = new URL(route.request().url()).searchParams;
        const view = params.get('view');
        if (view === 'session') return route.fulfill({ json: records(works.filter(item => item.id === params.get('id'))) });
        if (view === 'search') {
            const term = params.get('term')?.toLowerCase() ?? '';
            return route.fulfill({ json: { works: works.filter(item => !item.projectId && item.title?.toLowerCase().includes(term)) } });
        }
        expect(view).toBe('recents');
        const cursor = params.get('cursor') ?? '';
        cursors.push(cursor);
        await pageReady;
        if (failOnce && cursors.length === 1) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        // Repeat a boundary item so appending pages must deduplicate by work ID.
        const items = cursor === 'page/2+' ? works.slice(19, 40) : works.slice(40);
        return route.fulfill({ json: { ...records(items), ...recents(items, cursor === 'page/2+' ? 'page/3+' : null) } });
    });
    await page.route('**/api/data-agent/read', route => {
        expect(route.request().method()).toBe('PATCH');
        expect(route.request().postDataJSON()).toEqual({ sessionId: 'sales-1', requestId: 'sales-answer' });
        receipt.read = true;
        return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/data-agent/pin', route => {
        expect(route.request().method()).toBe('PATCH');
        const { kind, id, pinned } = route.request().postDataJSON();
        const target = (kind === 'project' ? projects : works).find(item => item.id === id);
        if (!target || !['project', 'work'].includes(kind) || typeof pinned !== 'boolean') return route.fulfill({ status: 400 });
        target.pinnedAt = pinned ? stamp : null;
        return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/turns', route => route.fulfill({ json: { turn: null } }));
    await page.route('**/api/chat/session/*', route => {
        const session = sessions.find(item => item.id === route.request().url().split('/').pop());
        if (session && route.request().method() === 'PATCH') {
            session.title = route.request().postDataJSON().title;
            works.find(work => work.id === session.id)!.title = session.title;
            return route.fulfill({ json: { code: 0 } });
        }
        const messages = session?.id === 'sales-7' ? [{ id: 'question', role: 'user', parts: [{ type: 'text', text: 'Check invoices' }] }] : [];
        const answer = { id: 'answer', role: 'assistant', metadata: { requestId: 'sales-answer' }, parts: [{ type: 'text', text: 'Invoice totals' }] };
        return route.fulfill({ json: { code: 0, data: { session, messages: session?.id === 'sales-1' ? [answer] : messages } } });
    });
    const searches: unknown[] = [];
    await page.route('**/api/chat/search', route => {
        expect(route.request().method()).toBe('POST');
        const body = route.request().postDataJSON();
        searches.push(body);
        const match = { sessionId: 'sales-7', title: 'Sales review 7', messageId: 'question', kind: 'message', snippet: 'Check invoices' };
        return route.fulfill({ json: { rows: body.term === 'invoices' ? [match] : [] } });
    });
    await page.goto('/');
    await page.goto(`/${new URL(page.url()).pathname.split('/')[1]}/work`);
    const sidebar = page.getByRole('complementary', { name: 'Works' });
    const group = (name: string) => sidebar.getByRole('region', { name, exact: true });
    const menu = (name: string) => page.getByRole('menuitem', { name, exact: true }).click();
    return { sidebar, group, menu, searches, cursors, search: sidebar.getByPlaceholder('Search works and outputs…') };
}

test('Recents opens a collapsed project conversation and clears only the displayed result', async ({ page, appErrors }, testInfo) => {
    const receipt = { read: false };
    const { group, sidebar } = await setup(page, { receipt });
    const second = await page.context().newPage();
    await second.emulateMedia({ colorScheme: 'dark' });
    const other = await setup(second, { receipt });
    const otherDots = other.sidebar.getByRole('img', { name: 'Completed, unread' });
    await expect(otherDots).toHaveCount(2);
    await other.sidebar.screenshot({ path: testInfo.outputPath('work-status-dark.png'), animations: 'disabled' });
    await page.bringToFront();
    const recent = group('Recents');
    const sales = group('Sales');
    const toggle = button(sales, 'Toggle Sales');
    const dots = sidebar.getByRole('img', { name: 'Completed, unread' });
    await expect(dots).toHaveCount(2);
    await expect(sidebar.getByText('Needs input')).toHaveCount(2);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(dots).toHaveCount(1);
    await recent.getByText('Sales review 1').click();
    await expect(page).toHaveURL(/chat=sales-1/);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(dots).toHaveCount(0);
    await toggle.click();
    await expect(sales.getByText('Sales review 1')).toBeVisible();
    await expect(dots).toHaveCount(0);
    await sales.getByText('Sales review 2').click();
    await expect(page).toHaveURL(/chat=sales-2/);
    await expect(sidebar.getByText('Needs input')).toHaveCount(2);
    await second.bringToFront();
    await second.reload();
    await expect(other.group('Sales').getByText('Sales review 1')).toBeVisible();
    await expect(otherDots).toHaveCount(0);
    await second.close();
    await expect(sales.getByText('Sales review 1')).toBeVisible();
    await expect(dots).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('Recents appends unique conversations on scroll, retries failed pages and stops at the end', async ({ page, appErrors }, testInfo) => {
    const { sidebar, group, cursors } = await setup(page, { paged: true, failOnce: true });
    const recent = group('Recents');
    const rows = button(recent, 'Work actions');
    const scrollToEnd = () => rows.last().evaluate(element => element.scrollIntoView({ block: 'center' }));
    await expect(rows).toHaveCount(20);
    await expect(button(recent, 'Show more')).toHaveCount(0);
    expect(cursors).toEqual([]);
    await scrollToEnd();
    await expect(button(sidebar, 'Retry')).toBeVisible();
    await expect(rows).toHaveCount(20);
    await button(sidebar, 'Retry').click();
    await expect(rows).toHaveCount(40);
    await expect(recent.getByText('Inventory review 6')).toHaveCount(1);
    await recent.evaluate(element => element.scrollIntoView({ block: 'start' }));
    await sidebar.screenshot({ path: testInfo.outputPath('work-recents.png'), animations: 'disabled' });
    await scrollToEnd();
    await expect(rows).toHaveCount(56);
    await scrollToEnd();
    await recent.getByText('General review 7').click();
    await expect(page).toHaveURL(/chat=general-7/);
    await expect(page.getByTestId('work-header')).toContainText('General review 7');
    expect(cursors).toEqual(['page/2+', 'page/2+', 'page/3+']);
    await page.reload();
    await expect(page.getByTestId('work-header')).toContainText('General review 7');
    await expectAppHealthy(appErrors);
});

test('Search finds a conversation beyond loaded Recents without paging through them', async ({ page, appErrors }) => {
    const { group, search, cursors, menu } = await setup(page, { paged: true });
    const recent = group('Recents');
    await expect(button(recent, 'Work actions')).toHaveCount(20);
    await search.fill('General review 6');
    await expect(recent.getByText('General review 6')).toBeVisible();
    await button(recent, 'Work actions').click();
    await menu('Rename work');
    await page.getByRole('textbox', { name: 'Work title' }).fill('Archived review');
    await button(page.getByRole('dialog'), 'Save').click();
    await expect(recent).toHaveCount(0);
    await search.fill('General review 7');
    await expect(recent.getByText('General review 7')).toBeVisible();
    await search.press('Enter');
    await expect(page.getByTestId('work-header')).toContainText('General review 7');
    expect(cursors).toEqual([]);
    await expectAppHealthy(appErrors);
});

test('Projects and project conversations expand independently while Recents stays flat', async ({ page, appErrors }) => {
    const { group } = await setup(page);
    const projects = group('Projects');
    const projectMenus = projects.getByRole('button', { name: /^Project actions for / });
    await expect(projectMenus).toHaveCount(5);
    const sales = group('Sales');
    const rows = button(sales, 'Work actions');
    await expect(rows).toHaveCount(5);
    await button(sales, 'Show more').click();
    await expect(rows).toHaveCount(7);
    await expect(button(group('Returns'), 'Work actions')).toHaveCount(5);
    await button(sales, 'Show less').click();
    await expect(rows).toHaveCount(5);
    await expect(button(group('Recents'), 'Work actions')).toHaveCount(56);
    await expect(button(group('Recents'), 'Show more')).toHaveCount(0);
    await button(projects, 'Show more').last().click();
    await expect(projectMenus).toHaveCount(7);
    const support = group('Support');
    await button(support, 'Show more').click();
    const selected = support.getByRole('button', { name: /Support review 7/ });
    await selected.click();
    await expect(page).toHaveURL(/chat=support-7/);
    await button(support, 'Show less').click();
    await button(projects, 'Show less').click();
    await expect(group('Operations')).toHaveCount(0);
    await expect(support.getByText('Support review 6')).toHaveCount(0);
    await expect(selected).toHaveAttribute('aria-current', 'page');
    await expectAppHealthy(appErrors);
});

test('Project and work pins survive reload and search shows one match', async ({ page, appErrors }, testInfo) => {
    const { sidebar, group, menu, search } = await setup(page);
    const project = group('Returns');
    const pinned = group('Pinned');
    const firstProject = group('Projects')
        .getByRole('button', { name: /^Project actions for / })
        .first();
    await button(project, 'Project actions for Returns').click();
    await menu('Pin project');
    await expect(firstProject).toHaveAccessibleName('Project actions for Returns');
    await button(project, 'Work actions').first().click();
    await menu('Pin work');
    await expect(pinned.getByText('Returns review 1')).toBeVisible();
    await page.reload();
    await expect(firstProject).toHaveAccessibleName('Project actions for Returns');
    await expect(pinned.getByText('Returns review 1')).toBeVisible();
    await expect(project.getByText('Returns review 1')).toHaveCount(0);
    await expect(group('Recents').getByText('Returns review 1')).toHaveCount(1);
    await sidebar.screenshot({ path: testInfo.outputPath('work-sidebar-pins.png'), animations: 'disabled' });
    await search.fill('Returns review 1');
    await expect(project.getByText('Returns review 1')).toBeVisible();
    await expect(pinned).toHaveCount(0);
    await button(sidebar, 'Clear search').click();
    await button(pinned, 'Work actions').click();
    await menu('Unpin work');
    await expect(project.getByText('Returns review 1')).toBeVisible();
    await expect(pinned).toHaveCount(0);
    await button(project, 'Project actions for Returns').click();
    await menu('Unpin project');
    await expect(firstProject).toHaveAccessibleName('Project actions for Sales');
    await expectAppHealthy(appErrors);
});

test('Search includes hidden works and scopes both title and history matches to the chosen project', async ({ page, appErrors }) => {
    const { sidebar, group, menu, search, searches } = await setup(page);
    await search.fill('review 7');
    await expect(sidebar.getByText(/review 7$/)).toHaveCount(8);
    await search.press('Escape');
    await expect(group('Support')).toHaveCount(0);
    await button(group('Sales'), 'Project actions for Sales').click();
    await menu('Search in project');
    await expect(search).toBeFocused();
    await search.fill('review 7');
    await expect(sidebar.getByText(/review 7$/)).toHaveCount(1);
    await expect(group('Sales').getByText('Sales review 7')).toBeVisible();
    await search.fill('invoices');
    await expect(sidebar.getByTestId('work-history-results')).toContainText('Check invoices');
    expect(searches.at(-1)).toEqual({ term: 'invoices', projectId: 'sales' });
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(group('Returns')).toHaveCount(0);
    await search.press('Escape');
    await expect(group('Returns')).toBeVisible();
    await search.fill('invoices');
    await expect(sidebar.getByTestId('work-history-results')).toBeVisible();
    expect(searches.at(-1)).toEqual({ term: 'invoices' });
    await search.press('Enter');
    await expect(page).toHaveURL(/message=question/);
    await expect(page.getByTestId('work-header')).toContainText('Sales review 7');
    await expectAppHealthy(appErrors);
});

for (const layout of ['desktop', 'mobile']) {
    test(`Recents preloads once near the bottom and shows loading on ${layout}`, async ({ page, appErrors }, testInfo) => {
        const mobile = layout === 'mobile';
        if (mobile) await page.setViewportSize({ width: 390, height: 844 });
        const nextPage = Promise.withResolvers<void>();
        const { cursors, sidebar } = await setup(page, { paged: true, pageReady: nextPage.promise });
        if (mobile) await page.getByRole('button', { name: 'Works', exact: true }).click();
        const panel = mobile ? page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search works and outputs…') }) : sidebar;
        const recent = panel.getByRole('region', { name: 'Recents' });
        const rows = button(recent, 'Work actions');
        const loading = panel.getByRole('status').filter({ hasText: 'Loading…' });
        const scrollNearEnd = (remaining: number) =>
            recent.evaluate((section, distance) => {
                const list = section.parentElement!;
                list.scrollTop = list.scrollHeight - list.clientHeight - distance;
            }, remaining);
        try {
            await expect(rows).toHaveCount(20);
            expect(cursors).toEqual([]);
            await scrollNearEnd(100);
            await expect.poll(() => cursors).toEqual(['page/2+']);
            await expect(recent).toHaveAttribute('aria-busy', 'true');
            await expect(loading).toBeInViewport();
            await expect(loading.locator('svg')).toBeVisible();
            const listBottom = await recent.evaluate(section => section.parentElement!.getBoundingClientRect().bottom);
            expect(await loading.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(listBottom);
            await panel.screenshot({ path: testInfo.outputPath('work-recents-loading.png'), animations: 'disabled' });
            await scrollNearEnd(60);
            await scrollNearEnd(10);
            await expect(rows).toHaveCount(20);
        } finally {
            nextPage.resolve();
        }
        await expect(rows).toHaveCount(40);
        await expect(recent).toHaveAttribute('aria-busy', 'false');
        await expect(loading).toBeHidden();
        expect(cursors).toEqual(['page/2+']);
        await expectAppHealthy(appErrors);
    });
}

test('Narrow Work sidebar supports keyboard search, header pins and project search', async ({ page, appErrors }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { menu } = await setup(page);
    const open = page.getByRole('button', { name: 'Works', exact: true });
    await open.click();
    const popup = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search works and outputs…') });
    const input = popup.getByRole('textbox');
    await input.fill('review 7');
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(popup).toBeHidden();
    await expect(page).toHaveURL(/chat=returns-7/);
    await button(page.getByTestId('work-header'), 'Work actions').click();
    await menu('Pin work');
    await open.click();
    await input.press('Escape');
    await expect(popup.getByRole('region', { name: 'Pinned' })).toContainText('Returns review 7');
    await button(popup, 'Project actions for Sales').click();
    await menu('Search in project');
    await expect(input).toBeFocused();
    await input.fill('review 6');
    await expect(popup.getByText('Sales review 6')).toBeVisible();
    await expect(popup.getByText('Returns review 6')).toHaveCount(0);
    expect(await popup.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expectAppHealthy(appErrors);
});
