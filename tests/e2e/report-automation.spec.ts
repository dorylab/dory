import { expect, type Page } from '@playwright/test';
import type { AutomationView, ScheduleView } from '@dory/shared/types/report-automation';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { expectAppHealthy, test } from './fixtures';
import { mockReportWorkingCopy } from './helpers/report-working-copy';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

test('Report schedules bind an explicit identity, pause before a rebind and keep a run history', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const now = new Date().toISOString();
    const document: WorkDocumentView = {
        id: 'schedule-fixture',
        revision: 4,
        version: 2,
        title: 'Orders',
        status: 'ready',
        chatId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        scope: { connectionIds: ['sales'] },
        content: { markdown: 'Sales', knowledge: [], visuals: [], evidence: [] },
    };
    await mockReportWorkingCopy(page, document, { userId: 'fixture' });
    await page.route('**/api/work-documents/' + document.id, route =>
        route.fulfill({ json: { document, versions: [{ revision: 4, version: 2, source: 'user', createdAt: now }], editorOwnerId: 'fixture' } }),
    );
    const data: AutomationView = {
        enabled: true,
        admin: true,
        accounts: [],
        jobs: [],
        sources: [
            {
                connectionId: 'sales',
                name: 'Orders DB',
                identities: [
                    { id: 'reader', name: 'Read only' },
                    { id: 'other', name: 'Alternate' },
                ],
            },
        ],
    };
    const submitted: string[] = [];
    await page.route('**/api/report-automation*', async route => {
        const req = route.request();
        if (req.method() === 'GET') return route.fulfill({ json: data });
        const body = req.postDataJSON();
        submitted.push(body.action);
        if (body.action === 'create') {
            expect(body.documentId).toBe(document.id);
            expect(body.revision).toBe(4);
            expect(body.bindings).toEqual([{ connectionId: 'sales', identityId: 'reader' }]);
            expect(body.cadence.zone).toBe('Asia/Shanghai');
            const job: ScheduleView = {
                id: 'j',
                name: body.name,
                documentId: document.id,
                updatedAt: now,
                state: 'active',
                reason: null,
                cadence: body.cadence,
                lastSuccess: null,
                nextAt: now,
                busy: false,
                serviceId: null,
                actor: 'me',
                runs: [],
            };
            data.jobs.push(job);
        } else {
            const job = data.jobs[0];
            expect(body.expected).toBe(job.updatedAt);
            if (body.action === 'rebind') {
                expect(body.bindings).toEqual([{ connectionId: 'sales', identityId: 'other' }]);
                job.state = 'paused';
            }
            if (body.action === 'resume') job.state = 'active';
            if (body.action === 'run') {
                job.lastSuccess = now;
                job.runs.push({ id: 'r', state: 'accepted', reason: null, scheduledAt: now, readAt: null, batchId: 'b', actorId: 'me', changedBy: 'me' });
            }
            if (body.action === 'pause') job.state = 'paused';
            if (body.action === 'cancel') data.jobs = [];
        }
        await route.fulfill({ json: { ok: true } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + org + '/reports/' + document.id);
    await page.getByTestId('report-toolbar').getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('button', { name: 'Schedules & inbox' }).click();
    const panel = page.getByRole('dialog');
    await panel.getByLabel('Schedule or service account name').fill('Morning sales');
    const create = panel.getByRole('button', { name: 'Create schedule' });
    await expect(create).toBeDisabled();
    await panel.getByRole('combobox', { name: 'Orders DB' }).click();
    await page.getByRole('option', { name: 'Read only' }).click();
    await panel.getByLabel('Time zone').fill('Asia/Shanghai');
    await create.click();
    await panel.getByRole('button', { name: 'Run now' }).click();
    await panel.getByText(/Run history \(1\)/).click();
    await expect(panel.getByText(/Accepted/)).toBeVisible();
    await panel.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Run now' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Reconfigure' }).click();
    await panel.getByRole('combobox', { name: 'Orders DB' }).click();
    await page.getByRole('option', { name: 'Alternate' }).click();
    await panel.getByRole('button', { name: 'Save paused' }).click();
    await expect(panel.getByRole('button', { name: 'Create schedule' })).toBeVisible();
    await panel.getByRole('button', { name: 'Resume' }).click();
    await expect(panel.getByRole('button', { name: 'Run now' })).toBeEnabled();
    page.once('dialog', d => d.accept());
    await panel.getByRole('button', { name: 'Remove schedule' }).click();
    await expect(panel.getByText('No schedules yet')).toBeVisible();
    expect(submitted).toEqual(['create', 'run', 'pause', 'rebind', 'resume', 'cancel']);
    await expectAppHealthy(appErrors);
});

test('An administrator can take over a paused job in the library without opening the original private report', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const updatedAt = new Date().toISOString();
    const job: ScheduleView = {
        id: 'team-job',
        documentId: 'private',
        revision: 4,
        name: 'Daily revenue',
        actor: 'Former grant',
        serviceId: 'disabled',
        state: 'paused',
        reason: 'access',
        updatedAt,
        lastSuccess: null,
        nextAt: updatedAt,
        busy: false,
        runs: [],
        cadence: { frequency: 'daily', zone: 'Asia/Shanghai', hour: 9, minute: 0, weekday: 1 },
    };
    const view: AutomationView = {
        admin: true,
        enabled: true,
        jobs: [job],
        sources: [],
        accounts: [
            { id: 'new', name: 'Replacement', documentId: 'private', revision: 4 },
            { id: 'old', name: 'Wrong revision', documentId: 'private', revision: 3 },
            { id: 'unrelated', name: 'Another report', documentId: 'another', revision: 4 },
        ],
    };
    const actions: string[] = [];
    await page.route('**/api/report-automation*', async route => {
        const request = route.request();
        if (request.method() === 'GET') {
            expect(new URL(request.url()).search).toBe('');
            return route.fulfill({ json: view });
        }
        const payload = request.postDataJSON();
        actions.push(payload.action);
        expect(payload).toMatchObject({ action: 'rebind', id: job.id, documentId: job.documentId, revision: 4, serviceId: 'new', bindings: [], expected: updatedAt });
        job.serviceId = 'new';
        job.actor = 'Replacement';
        job.reason = null;
        return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/');
    await page.goto('/' + new URL(page.url()).pathname.split('/')[1] + '/reports');
    await page.getByRole('tab', { name: /^Schedules & inbox/ }).click();
    const panel = page.getByRole('tabpanel', { name: 'Schedules', exact: true });
    const attention = panel.getByRole('button', { name: /Needs attention/ });
    await attention.click();
    await expect(page).toHaveURL(url => url.searchParams.get('attention') === 'true');
    await expect(page.getByRole('tab', { name: 'Inbox', exact: true })).not.toHaveText(/\d/);
    await panel.getByRole('button', { name: 'Reconfigure' }).click();
    const save = panel.getByRole('button', { name: 'Save paused' });
    await expect(save).toBeDisabled();
    await panel.getByRole('combobox', { name: 'Run as' }).click();
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.getByRole('option', { name: /Replacement/ }).click();
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(panel.getByText('No schedules need attention')).toBeVisible();
    await attention.click();
    await expect(panel.getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(actions).toEqual(['rebind']);
    await expectAppHealthy(appErrors);
});

type Delivery = ScheduleView['runs'][number];

function delivery(id: string, scheduledAt: string, finishedAt: string, read = false): Delivery {
    return { id, state: 'accepted', scheduledAt, finishedAt, readAt: read ? finishedAt : null, reason: null, actorId: 'me', changedBy: 'me', batchId: null };
}

function subscription(name: string, runs: Delivery[]): ScheduleView {
    const updatedAt = '2026-12-28T12:00:00.000Z';
    return {
        id: 'schedule-' + runs[0].id,
        name,
        documentId: 'orders',
        channel: 'inbox',
        actor: 'me',
        serviceId: null,
        state: 'active',
        reason: null,
        updatedAt,
        lastSuccess: runs[0].finishedAt ?? null,
        nextAt: '2027-01-04T09:00:00.000Z',
        busy: false,
        runs,
        cadence: { frequency: 'weekly', zone: 'UTC', hour: 9, minute: 0, weekday: 1 },
    };
}

async function openInbox(page: Page, jobs: ScheduleView[], onRead: (run: Delivery) => Promise<number>) {
    const view: AutomationView = { admin: false, enabled: true, accounts: [], sources: [], jobs };
    const reads: string[] = [];
    await page.route('**/api/report-automation*', async route => {
        const req = route.request();
        if (req.method() === 'GET') return route.fulfill({ json: view });
        expect(req.method()).toBe('PATCH');
        const body = req.postDataJSON();
        const job = jobs.find(item => item.id === body.id)!;
        const run = job.runs.find(item => item.id === body.runId)!;
        expect(body).toEqual({ action: 'read', id: job.id, runId: run.id, expected: job.updatedAt });
        reads.push(run.id);
        const status = await onRead(run);
        if (status !== 200) return route.fulfill({ status, json: { error: 'Delivery unavailable' } });
        run.readAt = new Date().toISOString();
        return route.fulfill({ json: { preview: { text: 'Private content of ' + run.id, path: '/reports', files: [] } } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + org + '/reports?tab=automation&view=inbox');
    const inbox = page.getByRole('tab', { name: 'Inbox', exact: true });
    await expect(inbox).toHaveAttribute('aria-selected', 'true');
    return { inbox, items: page.getByTestId('report-inbox-item'), preview: page.getByTestId('report-inbox-preview'), reads };
}

test('The inbox orders individual deliveries by completion time and keeps the final unread preview open', async ({ page, appErrors }) => {
    const weekly = subscription('Olist weekly', [
        delivery('latest', '2026-12-28T09:00:00Z', '2026-12-28T09:01:00Z'),
        delivery('previous', '2026-12-21T09:00:00Z', '2026-12-21T09:01:00Z', true),
    ]);
    const late = subscription('Delayed arrival', [delivery('late', '2026-12-28T08:00:00Z', '2026-12-28T10:00:00Z')]);
    const pending = Promise.withResolvers<void>();
    const { inbox, items, preview, reads } = await openInbox(page, [weekly, late], async run => {
        if (run.id === 'late') await pending.promise;
        return 200;
    });
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveAttribute('data-run-id', 'late');
    await expect(items.nth(1)).toHaveAttribute('data-run-id', 'latest');
    await expect(items.nth(2)).toHaveAttribute('data-run-id', 'previous');
    await expect(inbox).toContainText('2');
    expect(reads).toEqual([]);
    try {
        await items.first().click();
        await expect.poll(() => reads).toEqual(['late']);
        await expect(items.first()).toBeDisabled();
        await expect(items.first()).toHaveAttribute('data-read', 'false');
        await expect(inbox).toContainText('2');
    } finally {
        pending.resolve();
    }
    await expect(preview).toContainText('Private content of late');
    await expect(items.first()).toHaveAttribute('data-read', 'true');
    await expect(inbox).toContainText('1');
    await page.getByTestId('report-inbox-close').click();
    await page.getByTestId('report-inbox-unread-only').click();
    await expect(page).toHaveURL(url => url.searchParams.get('unread') === 'true');
    await expect(items).toHaveCount(1);
    await items.click();
    await expect(page.getByTestId('report-inbox-show-all')).toBeVisible();
    await expect(preview).toContainText('Private content of latest');
    await expect(inbox).toHaveAttribute('aria-selected', 'true');
    await expect(inbox).not.toHaveText(/\d/);
    await expect(items).toHaveCount(0);
    await page.getByTestId('report-inbox-show-all').click();
    await expect(items).toHaveCount(3);
    await items.last().click();
    await expect(preview).toContainText('Private content of previous');
    expect(reads).toEqual(['late', 'latest', 'previous']);
    await expectAppHealthy(appErrors);
});

test('A failed read keeps the item unread and a retry updates both badges without refetching on tab changes', async ({ page, appErrors }) => {
    const job = subscription('Olist weekly', [delivery('new', '2026-12-28T09:00:00Z', '2026-12-28T09:01:00Z')]);
    let attempts = 0;
    let lists = 0;
    // Strict Mode can cancel the first mount. Count only completed list loads.
    page.on('requestfinished', request => {
        if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/report-automation') lists++;
    });
    const { inbox, items, preview } = await openInbox(page, [job], async () => (++attempts === 1 ? 409 : 200));
    const automation = page.getByRole('tab', { name: 'Schedules & inbox', exact: true });
    await expect(items).toHaveCount(1);
    await page.getByRole('tab', { name: 'Schedules', exact: true }).click();
    await expect(page.getByTestId('report-schedule')).toHaveCount(1);
    await inbox.click();
    await expect(items).toHaveCount(1);
    expect(lists).toBe(1);
    await items.click();
    await expect(preview.getByRole('alert')).toContainText('The schedule has changed');
    await expect(inbox).toContainText('1');
    await expect(automation).toContainText('1');
    await preview.getByRole('button', { name: 'Try again' }).click();
    await expect(preview).toContainText('Private content of new');
    await expect(inbox).not.toHaveText(/\d/);
    await expect(automation).not.toHaveText(/\d/);
    expect(attempts).toBe(2);
    await expectAppHealthy(appErrors);
});

test('Late inbox responses never replace a newer preview and rejected reads clear private content', async ({ page, appErrors }) => {
    const job = subscription('Olist weekly', [delivery('slow', '2026-12-28T09:00:00Z', '2026-12-28T09:01:00Z'), delivery('fast', '2026-12-21T09:00:00Z', '2026-12-21T09:01:00Z')]);
    const pending = Promise.withResolvers<void>();
    let status = 200;
    const { items, preview } = await openInbox(page, [job], async run => {
        if (run.id === 'slow') await pending.promise;
        if (status === 410) job.runs = job.runs.filter(item => item.id !== run.id);
        if (status === 403) {
            job.reason = 'access';
            job.name = '—';
            job.runs = [];
        }
        return status;
    });
    await expect(items).toHaveCount(2);
    try {
        await items.first().click();
        await expect(items.first()).toBeDisabled();
        await items.last().click();
        await expect(preview).toContainText('Private content of fast');
    } finally {
        pending.resolve();
    }
    await expect(items.first()).toHaveAttribute('data-read', 'true');
    await expect(preview).toContainText('Private content of fast');

    status = 410;
    await items.first().click();
    await expect(items).toHaveCount(1);
    await expect(page.getByText(/Private content of/)).toHaveCount(0);
    status = 200;
    await items.click();
    await expect(preview).toContainText('Private content of fast');
    status = 403;
    await items.click();
    await expect(items).toHaveCount(0);
    await expect(page.getByText(/Private content of/)).toHaveCount(0);
    await expect(page.getByText('Olist weekly')).toHaveCount(0);
    await expectAppHealthy(appErrors);
});
