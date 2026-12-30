import { mockReportWorkingCopy } from './helpers/report-working-copy';
import { expect } from '@playwright/test';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import { expectAppHealthy, test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

test('publish previews only the selected visual and sends a saved revision, then revokes its link', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const now = new Date().toISOString();
    const document: WorkDocumentView = {
        id: 'publication-fixture',
        revision: 9,
        version: 2,
        title: 'Private analysis',
        status: 'ready',
        chatId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        scope: { connectionIds: [] },
        content: {
            layouts: { version: 1, defaultLayout: 'dashboard', unified: true },
            markdown: 'Private notes\n\n![Revenue](dory://visual/revenue)\n\n![Costs](dory://visual/costs)',
            knowledge: [],
            evidence: [
                {
                    artifactId: 'sales',
                    title: 'Secret source',
                    sql: 'select amount from private_orders',
                    rows: [{ amount: 704075.4, costs: 461860, email: 'alice@example.test' }],
                    capturedAt: now,
                    rowCount: 1,
                    truncated: false,
                    columns: ['amount', 'costs', 'email'],
                    connectionId: null,
                    connectionName: null,
                    runId: null,
                },
            ],
            visuals: [
                { id: 'revenue', title: 'Revenue', type: 'metric', evidenceId: 'sales', metric: { rowIndex: 0, column: 'amount' } },
                { id: 'costs', title: 'Costs', type: 'metric', evidenceId: 'sales', metric: { rowIndex: 0, column: 'costs' } },
            ],
        },
    };
    await mockReportWorkingCopy(page, document);
    const path = '**/api/work-documents/' + document.id;
    await page.route(path, route => route.fulfill({ json: { document, versions: [{ revision: 9, version: 2, source: 'user', createdAt: now }], editorOwnerId: 'fixture' } }));
    const share = { id: 'share', kind: 'link', title: 'Public sales', layout: 'dashboard', version: 2, expiresAt: now };
    let active = false;
    let body: unknown;
    await page.route(path + '/shares', route => {
        if (route.request().method() === 'POST') {
            active = true;
            body = route.request().postDataJSON();
            share.kind = route.request().postDataJSON().kind;
            return route.fulfill({ json: { share, path: '/report-share/fixture' } });
        }
        if (route.request().method() === 'DELETE') {
            active = false;
            return route.fulfill({ status: 204 });
        }
        return route.fulfill({ json: { shares: active ? [share] : [] } });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto(`/${organization}/reports/${document.id}`);
    await page.locator('[data-report-more]').click();
    await page.getByTestId('report-publish').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Shared title').fill(share.title);
    await expect(dialog.getByRole('checkbox', { name: 'Allow questions about shared content' })).toBeChecked();
    await dialog.getByRole('combobox', { name: 'Role for this report' }).click();
    await page.getByRole('option', { name: 'Report manager' }).click();
    await expect(dialog.getByRole('checkbox', { name: 'Create a fixed embed' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Create public read-only links' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Download' })).toBeChecked();
    await dialog.getByRole('combobox', { name: 'Audience' }).click();
    await page.getByRole('option', { name: 'Workspace members' }).click();
    await expect(dialog.getByText(/Access is checked on every visit/)).toBeVisible();
    await expect(dialog.getByLabel('Member email')).toHaveCount(0);
    await dialog.getByRole('combobox', { name: 'Audience' }).click();
    await page.getByRole('option', { name: 'Anyone with the link' }).click();
    await dialog.getByLabel('Access password').fill('fixture-password');
    const publish = dialog.getByTestId('report-publication-create');
    await expect(publish).toBeDisabled();
    await dialog.getByRole('checkbox', { name: 'Revenue' }).check();
    const preview = dialog.locator('iframe');
    await expect(preview).toHaveAttribute('srcdoc', /704,075\.4/);
    await expect(preview).not.toHaveAttribute('srcdoc', /Private|461,860|alice@|private_orders|Secret source/);
    await publish.click();
    await expect(dialog.getByTestId('report-publication-link')).toHaveValue(/report-share\/fixture/);
    expect(body).toEqual({ kind: 'link', password: 'fixture-password', revision: 9, layout: 'dashboard', locale: 'en', days: 7, title: share.title, itemIds: ['v_0_revenue'] });
    await dialog.getByRole('button', { name: 'Revoke' }).click();
    await expect(dialog.getByText('No active links')).toBeVisible();
    await expect(dialog.getByTestId('report-publication-link')).toHaveCount(0);
    expect(active).toBe(false);
    await dialog.getByRole('combobox', { name: 'Audience' }).click();
    await page.getByRole('option', { name: 'Embed on one site' }).click();
    await dialog.getByLabel('Website origin').fill('https://portal.example.test');
    await publish.click();
    const code = dialog.getByTestId('report-publication-embed');
    await expect(code).toContainText('<iframe');
    await expect(code.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(code.locator('iframe')).toHaveCount(0);
    await expect(code).toContainText('sandbox="allow-forms allow-downloads"');
    await dialog.getByRole('button', { name: 'Revoke' }).click();
    await expect(code).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('shared reports and conversations filter locally and keep the selected type on return', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const expiresAt = new Date(Date.now() + 86400000).toISOString();
    const report = { id: 'quarterly', kind: 'report', documentId: 'sales', title: 'Quarterly results', version: 3, actions: ['subscribe'], expiresAt };
    const thread = { id: 'analysis', kind: 'work', title: 'Order breakdown', actions: [], expiresAt };
    let requests = 0;
    let scheduleLoads = 0;
    page.on('requestfinished', request => {
        if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/report-automation') scheduleLoads++;
    });
    await page.route('**/api/report-automation*', route => route.fulfill({ json: { enabled: true, jobs: [], accounts: [], sources: [], admin: false } }));
    await page.route('**/api/shared-reader', route => {
        requests++;
        return route.fulfill({ json: { items: [report, thread] } });
    });
    await page.route('**/api/shared-reader/analysis', route => route.fulfill({ json: { ...thread, entries: [{ role: 'assistant', text: 'Orders up 15%' }], questions: [] } }));
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    const listPath = `/${org}/reports/shared`;
    await page.goto(listPath);
    const filter = page.getByRole('combobox', { name: 'Shared content type' });
    const reportLink = page.getByRole('link', { name: /Quarterly results/ });
    const threadLink = page.getByRole('link', { name: /Order breakdown/ });
    const subscribe = page.getByRole('button', { name: 'Subscribe', exact: true });
    await expect(filter).toHaveText('All types');
    await expect(reportLink).toContainText('v3');
    await expect(threadLink).toHaveAttribute('href', listPath + '/analysis');
    await expect(subscribe).toHaveCount(1);
    await expect.poll(() => scheduleLoads).toBe(1);
    await subscribe.click();
    await expect(page.getByRole('dialog').getByLabel('Time zone')).toBeVisible();
    expect(scheduleLoads).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const initialRequests = requests;
    await filter.click();
    await page.getByRole('option', { name: 'Report', exact: true }).click();
    await expect(threadLink).toHaveCount(0);
    await expect(reportLink).toHaveAttribute('href', listPath + '/quarterly?kind=report');
    await filter.click();
    await page.getByRole('option', { name: 'Work', exact: true }).click();
    await expect(page).toHaveURL(listPath + '?kind=work');
    await expect(reportLink).toHaveCount(0);
    await expect(subscribe).toHaveCount(0);
    expect(requests).toBe(initialRequests);
    await threadLink.click();
    await expect(page).toHaveURL(listPath + '/analysis?kind=work');
    await expect(page.getByText('Orders up 15%')).toBeVisible();
    await page.getByRole('link', { name: /Shared with me/ }).click();
    await expect(page).toHaveURL(listPath + '?kind=work');
    await expect(filter).toHaveText('Work');
    await expect(threadLink).toBeVisible();
    await expect(reportLink).toHaveCount(0);
    await page.goto(listPath + '?kind=invalid&tab=automation');
    await expect(filter).toHaveText('All types');
    await expect(reportLink).toHaveAttribute('href', listPath + '/quarterly');
    await expect(threadLink).toBeVisible();
    await expectAppHealthy(appErrors);
});

test('shared list distinguishes load failure, no matches and an empty inbox', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const item = { id: 'sales', kind: 'report', documentId: 'sales-doc', title: 'Private totals', actions: [], expiresAt: new Date(Date.now() + 86400000).toISOString() };
    let state: 'error' | 'ready' | 'empty' = 'error';
    await page.route('**/api/report-automation*', route => route.fulfill({ json: { enabled: true, jobs: [] } }));
    await page.route('**/api/shared-reader', route => {
        if (state === 'error') return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        return route.fulfill({ json: { items: state === 'ready' ? [item] : [] } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    const listPath = `/${org}/reports/shared`;
    await page.goto(listPath + '?kind=work');
    await expect(page.getByText('Could not load shared content.')).toBeVisible();
    state = 'ready';
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('No shared items of this type.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page).toHaveURL(listPath);
    await expect(page.getByRole('link', { name: /Private totals/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Subscribe', exact: true })).toHaveCount(0);
    state = 'empty';
    await page.reload();
    await expect(page.getByText('No active reports or conversations shared with you.')).toBeVisible();
    await expectAppHealthy(appErrors);
});

test('shared reader selects a permitted region, explores privately and sees a conflict before retrying the draft', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const id = 'shared-scenario';
    const item = { id, kind: 'report', title: 'Retail snapshot', version: 2, actions: ['edit', 'ask'], expiresAt: new Date(Date.now() + 86400000).toISOString() };
    const baseline = { choices: ['Hangzhou', 'Shanghai'], inputs: [{ label: 'Price change', control: 'slider', minimum: -50, maximum: 50, step: 1, baseline: 0, value: 0 }] };
    let revision = 4;
    let draft: unknown = null;
    const fields = [
        { id: 'c0', title: 'Sales', span: 2, chartType: 'bar' },
        { id: 'c1', title: 'Cost', span: 2, precision: null },
    ];
    const approved = '<strong>1,004,075.40</strong>';
    await page.route('**/api/shared-reader', route => route.fulfill({ json: { items: [item] } }));
    await page.route('**/api/shared-reader/' + id, route => {
        const request = route.request();
        if (request.method() === 'GET') return route.fulfill({ json: { ...item, html: approved, controls: baseline, questions: [], editor: { revision, fields, draft } } });
        const data = request.postDataJSON();
        if (data.action === 'explore') {
            expect(data.selection).toEqual({ narrow: 'Hangzhou', values: [5] });
            return route.fulfill({ json: { html: '<strong>739,279.17</strong>', controls: { ...baseline, narrow: 'Hangzhou', inputs: [{ ...baseline.inputs[0], value: 5 }] } } });
        }
        if (data.action === 'save') {
            expect(data.draft.placements.map((field: { id: string }) => field.id)).toEqual(['c1', 'c0']);
            expect(data.draft.placements[0].title).toBe('Approved cost');
            expect(data.draft.placements[0].precision).toBe(2);
            expect(data.draft.placements[1].chartType).toBe('line');
            if (revision === 4) {
                revision++;
                draft = data.draft;
                return route.fulfill({ status: 409, json: { error: 'Conflict' } });
            }
            expect(data.draft.revision).toBe(5);
            draft = null;
            revision++;
            fields.reverse();
            return route.fulfill({ json: { revision } });
        }
        return route.fulfill({ status: 400 });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/reports/shared');
    await page.getByRole('link', { name: /Retail snapshot/ }).click();
    const controls = page.getByTestId('reader-controls');
    await controls.getByRole('combobox', { name: 'Show only' }).click();
    await page.getByRole('option', { name: 'Hangzhou' }).click();
    await controls.getByRole('spinbutton').fill('5');
    await controls.getByRole('button', { name: 'Apply' }).click();
    const frame = page.locator('iframe[title="Retail snapshot"]');
    await expect(frame).toHaveAttribute('srcdoc', /739,279\.17/);
    await expect(page.getByRole('link', { name: 'Download' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start a new Work analysis' })).toBeEnabled();
    await controls.getByRole('button', { name: 'Reset' }).click();
    await expect(frame).toHaveAttribute('srcdoc', /1,004,075\.40/);
    await page.getByRole('button', { name: 'Move later' }).first().click();
    await page.getByRole('textbox', { name: 'Component 1 title' }).fill('Approved cost');
    await page.getByRole('combobox', { name: 'Decimal places' }).click();
    await page.getByRole('option', { name: 'Decimal places · 2', exact: true }).click();
    await page.getByRole('combobox', { name: 'Chart type' }).click();
    await page.getByRole('option', { name: 'Line', exact: true }).click();
    const save = page.getByRole('button', { name: 'Save a new report version' });
    await save.click();
    await expect(save).toBeDisabled();
    await page.getByRole('button', { name: 'Use the reviewed current version as the base' }).click();
    await save.click();
    await expect(page.getByText(/Base revision 6/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use the reviewed current version as the base' })).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('private Work thread treats shared code as inert and hides the snapshot on revocation', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const id = 'shared-thread';
    let active = true;
    await page.route('**/api/shared-reader/' + id, route => {
        if (!active) return route.fulfill({ status: 403, json: { error: 'Revoked' } });
        if (route.request().method() === 'POST') {
            expect(route.request().postDataJSON()).toEqual({ action: 'ask', question: 'Break this down' });
            active = false;
            return route.fulfill({ status: 403, json: { error: 'Revoked' } });
        }
        return route.fulfill({
            json: {
                id,
                kind: 'work',
                title: 'Approved snapshot',
                actions: ['ask'],
                entries: [{ role: 'assistant', text: '18,646 orders' }],
                questions: [{ question: 'Show an example', answer: 'Example\n```html\n<iframe src="/private"></iframe>\n```' }],
            },
        });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/work/shared/' + id);
    await expect(page.getByText('18,646 orders')).toBeVisible();
    await expect(page.locator('iframe[src="/private"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Ask about this snapshot' }).fill('Break this down');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('This link has expired or your access has changed.')).toBeVisible();
    await expect(page.getByText('18,646 orders')).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('personal Work keeps only a reference, reopens a private draft from the sidebar and blocks withdrawn access', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const shareId = 'approved-snapshot';
    const id = '966aa33f-223d-439e-9c4e-1220ee4055b9';
    const source = { id: shareId, kind: 'work', title: 'Approved orders', entries: [{ role: 'assistant', text: '18,646 orders' }] };
    let active = true;
    const work = { id, draft: '', revision: 1, questions: [] as { question: string; answer: string }[] };
    await page.route('**/api/data-agent', route => route.fulfill({ json: { projects: [], sessions: [], works: [], connections: [], models: [] } }));
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/turns', route => route.fulfill({ json: { turn: null } }));
    await page.route('**/api/shared-reader?works=1', route => route.fulfill({ json: { items: active ? [{ id, shareId, title: source.title, kind: 'work' }] : [] } }));
    await page.route('**/api/shared-reader/' + shareId, route => {
        if (!active) return route.fulfill({ status: 403, json: { error: 'Unavailable' } });
        if (route.request().method() === 'GET') return route.fulfill({ json: { ...source, actions: ['ask'], questions: [] } });
        const body = route.request().postDataJSON();
        expect(body.action).toBe('work');
        const input = body.input;
        if (input.op === 'new') expect(input).toEqual({ op: 'new', resume: false });
        else expect(input.id).toBe(id);
        if (input.op === 'draft') {
            work.draft = input.draft;
            work.revision++;
        }
        if (input.op === 'ask') {
            if (work.questions.length) {
                active = false;
                return route.fulfill({ status: 403, json: { error: 'Revoked' } });
            }
            work.questions.push({ question: input.question, answer: 'Only the shared result is available.' });
            work.draft = '';
            work.revision++;
        }
        return route.fulfill({ json: { work, source } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + org + '/reports/shared/' + shareId);
    await page.getByRole('button', { name: 'Start a new Work analysis' }).click();
    await expect(page).toHaveURL(new RegExp('/work\\?sharedWork=' + shareId + '\\.' + id + '$'));
    const panel = page.getByTestId('reader-work');
    await expect(panel.getByText('18,646 orders')).toBeVisible();
    await expect(panel.getByRole('link', { name: /Open shared source/ })).toHaveAttribute('href', '/' + org + '/reports/shared/' + shareId);
    const prompt = panel.getByRole('textbox', { name: 'Ask about this snapshot' });
    await prompt.fill('Which city?');
    await panel.getByRole('button', { name: 'Save my draft' }).click();
    await expect.poll(() => work.draft).toBe('Which city?');
    await page.goto('/' + org + '/work');
    const sidebar = page.getByRole('region', { name: 'My analyses of shared results' });
    await sidebar.getByRole('button', { name: /Approved orders/ }).click();
    await expect(prompt).toHaveValue('Which city?');
    await panel.getByRole('button', { name: 'Send' }).click();
    await expect(panel.getByText('Only the shared result is available.')).toBeVisible();
    await prompt.fill('What changed?');
    await panel.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('This link has expired or your access has changed.')).toBeVisible();
    await expect(page.getByText('18,646 orders')).toHaveCount(0);
    await expect(sidebar).toHaveCount(0);
    await expectAppHealthy(appErrors);
});
