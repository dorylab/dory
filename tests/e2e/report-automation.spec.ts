import { expect } from '@playwright/test';
import type { AutomationView, ScheduleView } from '@dory/shared/types/report-automation';
import { expectAppHealthy, test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

test('Report schedules bind an explicit identity, pause before a rebind and keep a run history', async ({ page, appErrors }) => {
    await mockWorkbenchApis(page, { initialConnections: [createWorkbenchConnection()] });
    const now = new Date().toISOString();
    const document = {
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
    await page.getByRole('button', { name: /Schedules & inbox/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Reconfigure' }).click();
    const save = dialog.getByRole('button', { name: 'Save paused' });
    await expect(save).toBeDisabled();
    await dialog.getByRole('combobox', { name: 'Run as' }).click();
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.getByRole('option', { name: /Replacement/ }).click();
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(actions).toEqual(['rebind']);
    await expectAppHealthy(appErrors);
});
