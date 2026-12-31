import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkProject } from '@dory/shared/types/work-project';
import { expect, type Page } from '@playwright/test';
import { expectAppHealthy, test } from './fixtures';
import { mockWorkbenchApis } from './helpers/workbench';

const stamp = '2026-12-12T12:00:00.000Z';
const billing: WorkProject = {
    id: 'billing',
    name: 'Billing review',
    instructions: 'Group invoices by month.',
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
    connectionIds: ['orders', 'ads'],
    databasesByConnection: { orders: ['sales', 'main'] },
    knowledgeModelIds: ['finance', 'marketing'],
};

async function setup(page: Page, projects: WorkProject[], initialProjectId: string | null) {
    await mockWorkbenchApis(page);
    const work = {
        id: 'revenue',
        type: 'global',
        title: 'Revenue comparison',
        projectId: initialProjectId,
        createdAt: stamp,
        updatedAt: stamp,
        projectSelection: null as AnalysisScope | null,
        scope: null as AnalysisScope | null,
    };
    const submissions: { projectId?: string; projectRevision?: number; analysisScope: AnalysisScope }[] = [];
    const models = [
        { name: 'Finance', id: 'finance', connectionIds: ['orders'] },
        { name: 'Marketing', id: 'marketing', connectionIds: ['ads'] },
        { name: 'Outside', id: 'outside', connectionIds: [] },
    ];
    await page.route('**/api/data-agent', route =>
        route.fulfill({
            json: {
                projects,
                sessions: [work],
                connections: [
                    { name: 'Orders', id: 'orders', type: 'postgres' },
                    { name: 'Ads', id: 'ads', type: 'postgres' },
                    { name: 'Other source', id: 'outside', type: 'postgres' },
                ],
                models,
            },
        }),
    );
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'user', organizationId: 'org', defaultModelLabel: 'Test model', aiModelOptions: [] } }),
    );
    await page.route('**/api/actions/execute', route => {
        const { actionId } = route.request().postDataJSON();
        if (actionId === 'schema.listDatabases')
            return route.fulfill({ json: { ok: true, data: { databases: ['main', 'sales', 'other'].map(value => ({ value, label: value })) } } });
        return route.fallback();
    });
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/work-projects', route => {
        const project = { ...billing, ...route.request().postDataJSON() };
        projects.push(project);
        return route.fulfill({ status: 201, json: { project } });
    });
    await page.route('**/api/work-projects/billing', route => {
        if (route.request().method() === 'DELETE') {
            projects.splice(0, 1);
            work.projectId = null;
            return route.fulfill({ json: { ok: true } });
        }
        expect(route.request().postDataJSON().revision).toBe(projects[0].revision);
        projects[0] = { ...projects[0], ...route.request().postDataJSON(), revision: projects[0].revision + 1 };
        return route.fulfill({ json: { project: projects[0] } });
    });
    await page.route('**/api/chat/session/revenue', route => {
        if (route.request().method() === 'PATCH') {
            work.projectId = route.request().postDataJSON().projectId;
            work.scope = null;
            work.projectSelection = null;
            return route.fulfill({ json: { projectId: work.projectId } });
        }
        return route.fulfill({
            json: {
                code: 0,
                data: {
                    session: work,
                    messages: [
                        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Previous question' }] },
                        { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Previous answer' }] },
                    ],
                },
            },
        });
    });
    await page.route('**/api/chat', route => {
        const body = route.request().postDataJSON();
        submissions.push(body);
        if (body.chatId === work.id) work.projectSelection = body.analysisScope;
        return route.fulfill({
            contentType: 'text/event-stream',
            body: 'data: {"type":"start","messageId":"new-answer","messageMetadata":{"projectContextReset":true}}\n\ndata: {"type":"text-start","id":"a"}\n\ndata: {"type":"text-delta","id":"a","delta":"New answer"}\n\ndata: {"type":"text-end","id":"a"}\n\ndata: {"type":"finish"}\n\ndata: [DONE]\n\n',
        });
    });
    await page.goto('/');
    const path = `/${new URL(page.url()).pathname.split('/')[1]}/work`;
    return { path, submissions, work };
}

test('create and edit a personal project with two sources, restricted databases, instructions and multiple knowledge bases', async ({ page, appErrors }, testInfo) => {
    const projects: WorkProject[] = [];
    const { path, submissions } = await setup(page, projects, null);
    await page.goto(path);
    await page.getByRole('button', { name: 'New project' }).click();
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await dialog.getByLabel('Project name').fill(billing.name);
    await expect(dialog.getByRole('button', { name: 'New project' })).toBeDisabled();
    await dialog.getByLabel(/Project instructions/).fill(billing.instructions);
    await dialog.getByRole('button', { name: 'Data sources' }).click();
    await page.getByRole('button', { name: 'Orders: Databases' }).click();
    await page.getByRole('option', { name: 'Orders: sales' }).click();
    await page.getByRole('option', { name: 'Orders: main' }).click();
    await page.getByRole('option', { name: 'Ads: Automatic databases' }).click();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Knowledge base', exact: true }).click();
    await page.getByRole('option', { name: 'Finance' }).click();
    await page.getByRole('option', { name: 'Marketing' }).click();
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('button', { name: 'Remove Finance' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('project-settings.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'New project' }).click();
    await expect(page).toHaveURL(/project=billing/);
    expect(projects).toEqual([billing]);
    await page.reload();
    await expect(page.getByText('2 data sources · 2 knowledge bases')).toBeVisible();
    await page.getByRole('button', { name: 'Data sources', exact: true }).click();
    await page.getByRole('button', { name: 'Orders: Databases' }).click();
    await expect(page.getByRole('option', { name: 'Orders: main' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('option', { name: 'Orders: other' })).toHaveCount(0);
    await expect(page.getByRole('option', { name: /Other source/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Project actions for Billing review' }).click();
    await page.getByRole('menuitem', { name: 'Edit project' }).click();
    await page.getByLabel('Project name').fill('Billing analysis');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'New work in Billing analysis' }).click();
    await page.getByTestId('agent-composer').getByRole('textbox').fill('Summarize this month');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => submissions[0]).toMatchObject({ projectId: 'billing', projectRevision: 2, analysisScope: { connectionMode: 'auto', knowledgeMode: 'auto' } });
    await expect(page.getByText('New answer')).toBeVisible();
    await page.getByRole('button', { name: 'New Work', exact: true }).click();
    await expect(page).not.toHaveURL(/project=/);
    await expect(page.getByRole('button', { name: 'Knowledge base', exact: true })).toHaveText('Auto');
    await expectAppHealthy(appErrors);
});

test('move, search, collapse, unassign and delete projects without losing work history', async ({ page, appErrors }, testInfo) => {
    const { path } = await setup(page, [billing], null);
    await page.goto(path + '?chat=revenue');
    const move = async (name: string) => {
        await page.getByTestId('work-header').getByRole('button', { name: 'Work actions' }).click();
        await page.getByRole('menuitem', { name: 'Move to project' }).click();
        await page.getByRole('combobox', { name: 'Destination' }).click();
        await page.getByRole('option', { name }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
    };
    await move(billing.name);
    const group = page.getByRole('region', { name: billing.name });
    await expect(group.getByText('Revenue comparison')).toBeVisible();
    await expect(page.getByText(/The scope changed/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('project-group.png'), animations: 'disabled' });
    await group.getByRole('button', { name: 'Toggle Billing review' }).click();
    await expect(group.getByText('Revenue comparison')).toHaveCount(0);
    const search = page.getByPlaceholder('Search works and outputs…');
    await search.fill('billing');
    await expect(group.getByText('Revenue comparison')).toBeVisible();
    await search.press('Enter');
    await search.fill('');
    const input = page.getByTestId('agent-composer').getByRole('textbox');
    await input.fill('Keep my draft');
    await group.getByRole('button', { name: 'Toggle Billing review' }).click();
    await expect(group.getByText('Revenue comparison')).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(input).toHaveText('Keep my draft');
    await group.getByRole('button', { name: 'New work in Billing review' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(input).toHaveText('Keep my draft');
    await group.getByRole('button', { name: 'New work in Billing review' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard draft' }).click();
    await expect(page.getByText('2 data sources · 2 knowledge bases')).toBeVisible();
    await expect(input).toHaveText('');
    await group.getByText('Revenue comparison').click();
    await move('Ungrouped');
    await expect(group.getByText('Revenue comparison')).toHaveCount(0);
    await move(billing.name);
    await page.goto(path + '?chat=revenue&project=stale&sources=outside');
    await expect(page.getByTestId('work-header')).toContainText(billing.name);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.getByRole('button', { name: 'Works', exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath('project-mobile.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Project actions for Billing review' }).click();
    await page.getByRole('menuitem', { name: 'Delete project' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete project' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('work-header')).toContainText('Revenue comparison');
    await expect(page.getByText('Previous answer')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Knowledge base', exact: true })).toHaveText('Auto');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expectAppHealthy(appErrors);
});

test('project scopes block unavailable resources, allow explicit subsets and keep @ references inside the project', async ({ page, appErrors }, testInfo) => {
    const project = { ...billing, knowledgeModelIds: [...billing.knowledgeModelIds, 'unavailable'] };
    const { path, submissions } = await setup(page, [project], project.id);
    await page.route('**/api/work-projects/billing/references', route => {
        expect(route.request().postDataJSON().scope.connectionMode).toBe('none');
        return route.fulfill({ json: { options: [{ reference: { kind: 'report', id: 'report', title: 'Scoped report', revision: 2 }, detail: 'Report · v2' }] } });
    });
    await page.goto(path + '?chat=revenue');
    const input = page.getByTestId('agent-composer').getByRole('textbox');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await input.fill('hello');
    await expect(page.getByText(/Check the selected resources/)).toBeVisible();
    await expect(send).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('project-missing-resource.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Knowledge base', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Outside' })).toHaveCount(0);
    await page.getByRole('option', { name: /Remove unavailable knowledge base/ }).click();
    await page.keyboard.press('Escape');
    await expect(send).toBeEnabled();
    await page.getByRole('button', { name: 'Data sources', exact: true }).click();
    await page.getByRole('option', { name: 'No data sources' }).click();
    await page.keyboard.press('Escape');
    await input.fill('@Scoped');
    await page.getByRole('option', { name: /Scoped report/ }).click();
    await send.click();
    await expect
        .poll(() => submissions[0])
        .toMatchObject({
            projectId: 'billing',
            analysisScope: { connectionIds: [], connectionMode: 'none', knowledgeMode: 'manual', knowledgeModelIds: ['finance', 'marketing'] },
        });
    await expect(page.getByText('New context started here')).toHaveCount(1);
    await page.goto(path + '?chat=revenue');
    await expect(page.getByRole('button', { name: 'Knowledge base', exact: true })).toHaveText('2 knowledge bases');
    await expect(page.getByRole('button', { name: 'Data sources', exact: true })).toHaveText('No data sources');
    await page.getByRole('button', { name: 'Reset to project' }).click();
    await expect(page.getByText(/Check the selected resources/)).toBeVisible();
    await page.goto(path + '?project=deleted');
    await expect(page.getByText('This project is no longer available.')).toBeVisible();
    await expect(send).toHaveCount(0);
    await expectAppHealthy(appErrors);
});
