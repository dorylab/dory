import { expect, type Page } from '@playwright/test';
import type { WorkWriteBatch, WorkWriteStep } from '@dory/shared/types/work-write';

import { expectAppHealthy, test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

const session = { workModelConfigId: 'write-model', id: 'trace-chat', title: 'Review changes', type: 'global', connectionId: null };
const original = 'Insert 222 into REVINFO.';
const requestId = 'review-request';
const first: WorkWriteStep = { kind: 'insert', table: '"main"."REVINFO"', sql: 'INSERT INTO "main"."REVINFO" ("id") VALUES (?)', params: [], status: 'success', affected: 1 };
const second: WorkWriteStep = { kind: 'update', table: '"main"."orders"', sql: 'UPDATE "main"."orders" SET note = ?', params: [], status: 'failed', reason: 'metadata' };
const third: WorkWriteStep = { kind: 'delete', table: '"main"."archive"', sql: 'DELETE FROM "main"."archive" WHERE id = ?', params: [] };

async function setup(page: Page, status: WorkWriteBatch['status'], steps: WorkWriteStep[], editable = false) {
    const connection = createWorkbenchConnection();
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const completion = { status: 'partial', completed: [], unfinished: ['APPROVAL_PENDING'], canContinue: false };
    const messages = [
        { id: 'original', role: 'user', parts: [{ type: 'text', text: original }] },
        {
            id: 'reply',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Fixed approval notice' }],
            metadata: { userMessageId: 'original', requestId, approvalNotice: true, completion },
        },
    ];
    const batch: WorkWriteBatch = { id: 'receipt', requestId, connection: 'Review SQLite', database: 'main', status, steps };
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [session] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'user', organizationId: 'org', defaultModelLabel: null, aiModelOptions: [{ id: session.workModelConfigId, label: 'Write model' }] } }),
    );
    await page.route('**/api/chat/session/trace-chat', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/work-writes', route =>
        route.fulfill({
            json: {
                mode: 'full',
                writable: true,
                saved: true,
                allowFull: true,
                policyRevision: 'policy',
                editableRequestIds: editable ? [requestId] : [],
                approvalOnlyRequestId: batch.status === 'pending' ? requestId : null,
                batches: [batch],
                actions: [],
            },
        }),
    );
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/work?chat=trace-chat&panel=closed');
    const log = page.getByRole('log');
    const card = log.getByTestId('work-write-batch');
    await expect(card).toHaveAttribute('data-state', status);
    await expect(log).not.toContainText('Fixed approval notice');
    return { batch, log, card, edit: log.getByRole('button', { name: 'Edit original request' }), composer: page.getByTestId('agent-composer') };
}

test('partial, uncertain and queued statements are shown individually without exposing a batch retry', async ({ page, appErrors }, testInfo) => {
    const { batch, log, card, edit } = await setup(page, 'failed', [first, second, third]);
    await expect(page.getByTestId('work-header').getByRole('status')).toContainText('Partially completed');
    await expect(card.getByRole('button', { name: '3 statements · Partially completed' })).toHaveAttribute('aria-expanded', 'true');
    await expect(card).toContainText('Inserted 1 row into main.REVINFO');
    await expect(card).toContainText('Failed to update main.orders');
    await expect(card).toContainText('Schema changed');
    await expect(card).toContainText('Skipped · Delete from main.archive');
    await expect(edit).toHaveCount(0);
    await expect(log.getByTestId('chat-completion')).toHaveCount(0);
    await expect(card.getByTestId('trace-sql')).toHaveCount(0);
    await card.getByRole('button', { name: 'View SQL' }).nth(1).press('Enter');
    await expect(card.getByTestId('trace-sql')).toContainText(second.sql);
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('partial-write.png') });
    batch.status = 'unknown';
    batch.steps[1] = { ...second, status: 'running', reason: undefined };
    await page.reload();
    await expect(card).toContainText('Write outcome unknown');
    await expect(card).toContainText('Check the database before retrying');
    await expect(card).toContainText('Inserted 1 row into main.REVINFO');
    await expect(card).not.toContainText('0 rows');
    await expect(edit).toHaveCount(0);
    batch.status = 'running';
    await page.reload();
    await expect(card).toContainText('Queued · Delete from main.archive');
    await expect(card).not.toContainText('Skipped');
    await expectAppHealthy(appErrors);
});

test('editing an eligible failure is isolated from normal drafts and approval remains required in Full access', async ({ page, appErrors }, testInfo) => {
    const { card, edit, composer, batch } = await setup(page, 'failed', [second], true);
    await expect(card.getByRole('button', { name: 'Failed to update main.orders' })).toHaveAttribute('aria-expanded', 'true');
    await expect(card).toContainText('Schema changed');
    const input = composer.getByRole('textbox');
    await input.fill('Existing draft');
    await edit.click();
    await expect(input).toHaveValue(original);
    await expect(input).toBeFocused();
    await expect(composer).toContainText('Approval required for this request only');
    await composer.getByRole('button', { name: 'Cancel editing' }).click();
    await expect(input).toHaveText('Existing draft');
    await edit.click();
    await input.fill('Insert 223 into REVINFO.');
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('edit-write.png') });
    const sent: Record<string, unknown>[] = [];
    await page.route('**/api/chat', route => {
        sent.push(route.request().postDataJSON());
        return route.fulfill({
            contentType: 'text/event-stream',
            headers: { 'x-vercel-ai-ui-message-stream': 'v1' },
            body: 'data: {"type":"start","messageId":"fresh"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\ndata: [DONE]\n\n',
        });
    });
    await input.press('Enter');
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
        retryWriteRequestId: requestId,
        writeChoice: { mode: 'full' },
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Insert 223 into REVINFO.' }] }],
        references: [],
    });
    expect(sent[0].requestMessageId).not.toBe('original');
    expect(sent[0].messageId).toBeUndefined();
    await expect(composer.getByRole('combobox', { name: /AI permissions/ })).toHaveText('Full access');
    await expect(input).toHaveText('Existing draft');
    expect(sent).toHaveLength(1);
    batch.status = 'pending';
    batch.steps = [{ ...first, status: undefined, affected: undefined, params: [223], paramLabels: ['id'] }];
    await page.reload();
    await expect(card.getByRole('button', { name: 'Approve & Run' })).toBeVisible();
    await expect(card).toContainText('id = 223');
    await expect(composer.getByRole('combobox', { name: /AI permissions/ })).toHaveText('Full access');
    await expectAppHealthy(appErrors);
});

test('rejected writes show only the review summary and legacy records have no empty expander', async ({ page, appErrors }, testInfo) => {
    const { batch, card, edit, log } = await setup(page, 'rejected', []);
    await expect(card).toContainText('Rejected · Review SQLite');
    await expect(card.getByRole('button')).toHaveCount(0);
    await expect(log.getByTestId('chat-completion')).toHaveCount(0);
    batch.rejectedSummary = [{ kind: first.kind, table: first.table }];
    await page.reload();
    await expect(card).toContainText('Rejected insert into main.REVINFO');
    await expect(card.getByRole('button')).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    batch.rejectedSummary.push({ kind: 'delete', table: '"main"."' + 'o'.repeat(100) + '"' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await card.getByRole('button', { name: 'Rejected · 2 statements' }).press('Enter');
    await expect(card).toContainText('1. Insert into main.REVINFO');
    await expect(card).toContainText('2. Delete from main.');
    await expect(card.getByTestId('trace-sql')).toHaveCount(0);
    await expect(log.getByTestId('chat-completion')).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('rejected-narrow.png') });
    batch.status = 'expired';
    await page.reload();
    await expect(card).toHaveAttribute('data-state', 'expired');
    await expect(card.getByRole('button')).toHaveCount(0);
    await expect(edit).toHaveCount(0);
    await expectAppHealthy(appErrors);
});
