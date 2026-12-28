import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkProject } from '@dory/shared/types/work-project';
import { expect, type Locator, type Page } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';
import { mockWorkbenchApis } from './helpers/workbench';

const stamp = '2026-12-12T12:00:00.000Z';
const button = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true });

async function setup(page: Page) {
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
    const sessions = works.map(({ id, projectId, title }) => ({ id, projectId, title, type: 'global', scope: { connectionIds: [], knowledgeModelIds: ['metrics'] } }));
    const models = [{ id: 'metrics', name: 'Metrics', connectionIds: [] }];
    await page.route('**/api/data-agent', route => route.fulfill({ json: { projects, sessions, works, connections: [], models } }));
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
        const messages = session?.id === 'sales-7' ? [{ id: 'question', role: 'user', parts: [{ type: 'text', text: 'Check invoices' }] }] : [];
        return route.fulfill({ json: { code: 0, data: { session, messages } } });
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
    return { sidebar, group, menu, searches, search: sidebar.getByPlaceholder('Search works and outputs…') };
}

test('Projects and each work list expand independently and keep the active work visible', async ({ page, appErrors }) => {
    const { group } = await setup(page);
    const projects = group('Projects');
    const projectMenus = projects.getByRole('button', { name: /^Project actions for / });
    await expect(projectMenus).toHaveCount(5);
    for (const name of ['Sales', 'Ungrouped']) {
        const rows = button(group(name), 'Work actions');
        await expect(rows).toHaveCount(5);
        await button(group(name), 'Show more').click();
        await expect(rows).toHaveCount(7);
        await expect(button(group('Returns'), 'Work actions')).toHaveCount(5);
        await button(group(name), 'Show less').click();
        await expect(rows).toHaveCount(5);
    }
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

test('Project and work pins survive reload and appear once in the sidebar', async ({ page, appErrors }, testInfo) => {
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
    await expect(sidebar.getByText('Returns review 1')).toHaveCount(1);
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
