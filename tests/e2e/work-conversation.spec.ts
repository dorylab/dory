import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import type { WorkDocumentView, WorkVisual } from '@dory/shared/types/work-document';
import { parseReport, reportEmbeds } from '../../apps/web/lib/work-documents/report-core';
import { expectAppHealthy, test } from './fixtures';

const session = { id: 'conversation-fixture', type: 'global', title: 'Coffee orders', connectionId: null };
const now = '2026-12-26T07:00:00.000Z';

async function mockWork(page: Page) {
    let snapshot = { revision: 0, drafts: [] as { id: string; text: string }[] };
    await page.route('**/api/chat/turns/queue', route => {
        const { save } = route.request().postDataJSON();
        if (save) {
            if (save.revision !== snapshot.revision) return route.fulfill({ status: 409 });
            snapshot = { revision: save.revision + 1, drafts: save.drafts };
        }
        return route.fulfill({ json: snapshot });
    });
    await page.route('**/api/chat/turns', route => route.fulfill({ json: { turn: null } }));
    await page.route('**/api/data-agent', route => route.fulfill({ json: { sessions: [session], connections: [], models: [] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', defaultModelLabel: 'System', aiModelOptions: [] } }),
    );
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages: [] } } }));
    await page.route('**/api/ai/availability?purpose=work', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
    await page.route('**/api/chat/work-writes', route => route.fulfill({ json: { saved: true, mode: 'read', writable: false, batches: [], actions: [] } }));
    await page.route('**/api/work-documents?chatId=*', route => route.fulfill({ json: { documents: [] } }));
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    return new URL(page.url()).pathname.split('/')[1];
}

function reportFixture(): WorkDocumentView {
    const visuals: WorkVisual[] = [{ id: 'orders', type: 'chart', title: 'Orders by city', evidenceId: 'monthly', chart: { type: 'bar', xKey: 'city', yKey: 'orders' } }];
    const evidence = [
        {
            snapshotId: 'snapshot',
            artifactId: 'monthly',
            title: 'Orders by city',
            connectionId: 'orders',
            connectionName: 'Coffee',
            sql: 'SELECT city, orders FROM monthly',
            capturedAt: now,
            columns: ['city', 'orders'],
            rows: [{ city: 'London', orders: 27 }],
            rowCount: 1,
            truncated: false,
            runId: null,
        },
    ];
    const body = '# Coffee sales\n\n<Chart source="orders" />';
    return {
        id: 'coffee-sales',
        title: 'Coffee sales',
        revision: 2,
        version: 2,
        chatId: session.id,
        status: 'ready',
        scope: { connectionIds: [] },
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        content: {
            schemaVersion: 1,
            format: 'restricted-mdx',
            body,
            markdown: parseReport(body, visuals).presentation,
            visuals,
            embeds: reportEmbeds(visuals, evidence),
            evidence,
            knowledge: [],
            diagnostics: [],
        },
    };
}

test('Work keeps chart, version and original conversation for a question, or starts a clean conversation on request', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const organization = await mockWork(page);
    const document = reportFixture();
    await page.route('**/api/work-documents/coffee-sales*', route =>
        route.fulfill({ json: { document, editorOwnerId: 'viewer', versions: [{ revision: 2, version: 2, source: 'user', createdAt: now }] } }),
    );
    const requests: unknown[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    const report = '/' + organization + '/reports/coffee-sales';
    await page.goto(report);
    const actions = page.getByTestId('report-visual-actions').first();
    await actions.click();
    await page.getByRole('menuitem', { name: 'Ask about this component' }).click();
    const target = page.getByTestId('work-report-target');
    await expect(target).toHaveText('Ask about Orders by city · v2');
    expect(new URL(page.url()).searchParams.get('chat')).toBe(session.id);
    const composer = page.getByTestId('agent-composer');
    await expect(composer.getByRole('textbox')).toHaveText('');
    expect(requests).toHaveLength(0);
    await composer.getByRole('textbox').fill('Which city has more orders?');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
        .poll(() => requests[0])
        .toMatchObject({
            chatId: session.id,
            documentId: document.id,
            outputIntent: 'answer',
            writeChoice: { mode: 'read' },
            references: [{ kind: 'report', id: document.id, revision: 2, visualId: 'orders', visualMode: 'ask' }],
        });
    await expect(target).toHaveCount(0);
    await actions.click();
    await page.getByRole('menuitem', { name: 'Edit with AI' }).click();
    await expect(target).toHaveText('Edit Orders by city · v2');
    await target.getByRole('button').click();
    await expect(target).toHaveCount(0);
    await actions.click();
    await page.getByRole('menuitem', { name: 'Start a new Work' }).click();
    await expect(target).toHaveText('Ask about Orders by city · v2');
    await expect.poll(() => new URL(page.url()).searchParams.get('chat')).toBeNull();
    await expect(page.getByText('Which city has more orders?', { exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(1);
    await expectAppHealthy(appErrors);
});

// Keep each stream open until the test releases it, including the first partial reply.
async function holdStreams(page: Page) {
    await page.addInitScript(() => {
        const original = window.fetch;
        window.fetch = async (input, init) => {
            if (!String(input).endsWith('/api/chat')) return original(input, init);
            const request = JSON.parse(String(init?.body));
            const last = request.messages.at(-1);
            const text = last.parts[0].text;
            if (text === 'Original') window.dispatchEvent(new CustomEvent('start-turn', { detail: last.id }));
            const encoder = new TextEncoder();
            return new Response(
                new ReadableStream({
                    start(controller) {
                        const send = (value: object) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\n\n'));
                        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Stopped', 'AbortError')), { once: true });
                        send({ type: 'text-start', id: 'reply' });
                        send({ type: 'text-delta', id: 'reply', delta: 'Reply to ' + text });
                        window.addEventListener(
                            'apply-steer',
                            event => {
                                send({ type: 'text-delta', id: 'reply', delta: ' → ' + (event as CustomEvent).detail });
                            },
                            { once: true },
                        );
                        window.addEventListener(
                            'finish-reply',
                            () => {
                                if (init?.signal?.aborted) return;
                                send({ type: 'text-end', id: 'reply' });
                                controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                                controller.close();
                            },
                            { once: true },
                        );
                    },
                }),
                { headers: { 'Content-Type': 'text/event-stream' } },
            );
        };
    });
}

test('Work queues, edits, drops and sends exactly one follow-up after a stream finishes', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    await holdStreams(page);
    const org = await mockWork(page);
    await page.goto('/' + org + '/work?chat=' + session.id);
    const composer = page.getByTestId('agent-composer');
    const entry = composer.getByRole('textbox');
    const queue = page.getByTestId('work-queue');
    await entry.fill('First');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Reply to First', { exact: true })).toBeVisible();
    for (const text of ['To edit', 'To cancel']) {
        await entry.fill(text);
        await composer.getByRole('button', { name: 'Queue message' }).click();
        await expect(queue.getByText(text, { exact: true })).toBeVisible();
    }
    await queue.getByRole('button', { name: 'Cancel queued message' }).last().click();
    await queue.getByRole('button', { name: 'Edit queued message' }).click();
    await queue.getByRole('textbox').fill('Final');
    await queue.getByRole('button', { name: 'Save message' }).click();
    await expect(queue.getByText('Final', { exact: true })).toBeVisible();
    await expect(page.getByText('Reply to Final', { exact: true })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expect(page.getByText('Reply to Final', { exact: true })).toBeVisible();
    await expect(queue).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    await expect(page.getByText('Final', { exact: true })).toHaveCount(1);
    await expect(page.getByText(/To edit|To cancel/)).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('Work searches across turns and prepares a report from the selected answer without replacing the draft', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    const messages = [
        { id: 'ask-city', role: 'user', parts: [{ type: 'text', text: 'Orders by location' }] },
        { id: 'first-answer', role: 'assistant', parts: [{ type: 'text', text: 'London sold 27 coffees.' }] },
        { id: 'ask-items', role: 'user', parts: [{ type: 'text', text: 'Which product?' }] },
        { id: 'second-answer', role: 'assistant', parts: [{ type: 'text', text: 'Espresso leads in London.' }] },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    const requests: unknown[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    await page.getByRole('button', { name: 'Search this conversation' }).click();
    const search = page.getByTestId('work-message-search');
    const input = search.getByRole('searchbox');
    await input.fill('NOTFOUND');
    await expect(search.getByRole('status')).toHaveText('No matches');
    await input.fill('london');
    await expect(search.getByRole('status')).toHaveText('1 / 2');
    await input.press('Enter');
    await expect(search.getByRole('status')).toHaveText('2 / 2');
    await input.press('Shift+Enter');
    await expect(search.getByRole('status')).toHaveText('1 / 2');
    await input.press('Escape');
    await expect(search).toHaveCount(0);
    const composer = page.getByTestId('agent-composer');
    await composer.getByRole('textbox').fill('Create a city dashboard');
    await page.getByRole('button', { name: 'Create report from answer' }).first().click();
    await expect(composer).toContainText('Report from “London sold 27 coffees.”');
    await expect(composer.getByRole('textbox')).toHaveText('Create a city dashboard');
    expect(requests).toHaveLength(0);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
        .poll(() => requests[0])
        .toMatchObject({ chatId: session.id, documentId: null, references: [], outputIntent: 'report', sourceMessageId: 'first-answer', writeChoice: { mode: 'read' } });
    await expect(composer).not.toContainText('Report from');
    await expectAppHealthy(appErrors);
});

async function startQueued(page: Page, org: string) {
    await page.goto('/' + org + '/work?chat=' + session.id);
    const composer = page.getByTestId('agent-composer');
    const entry = composer.getByRole('textbox');
    const queue = page.getByTestId('work-queue');
    await entry.fill('Original');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Reply to Original', { exact: true })).toBeVisible();
    await entry.fill('New focus');
    await entry.press('Enter');
    await expect(queue.getByText('New focus', { exact: true })).toBeVisible();
    return queue;
}

test('Work redirects a read-only step inside the running turn without resending either question', async ({ page, appErrors }) => {
    let messageId = '',
        steerId = '',
        steerText = '';
    let applied = false;
    await page.exposeFunction('rememberTurn', (id: string) => {
        messageId = id;
    });
    await page.addInitScript(() =>
        window.addEventListener('start-turn', event => (window as Window & { rememberTurn?: (id: string) => void }).rememberTurn?.((event as CustomEvent).detail)),
    );
    await holdStreams(page);
    const org = await mockWork(page);
    await page.route('**/api/chat/turns', route => {
        const body = route.request().postDataJSON();
        if (body.action === 'steer') {
            steerId = body.id;
            steerText = body.text;
        }
        return route.fulfill({
            json: {
                turn: !messageId
                    ? null
                    : { requestId: 'active', messageId, status: 'running', ordinal: 1, steerable: !applied, steerId: steerId || null, steerApplied: applied, approval: false },
            },
        });
    });
    const queue = await startQueued(page, org);
    await queue.getByRole('button', { name: 'Redirect' }).click();
    await expect(queue).toContainText('Will redirect');
    expect(steerText).toBe('New focus');
    await page.evaluate(text => window.dispatchEvent(new CustomEvent('apply-steer', { detail: text })), steerText);
    applied = true;
    await expect(page.getByText('Reply to Original → New focus', { exact: true })).toBeVisible();
    await expect(queue).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expect(page.getByText('Original', { exact: true })).toHaveCount(1);
    await expect(page.getByText('New focus', { exact: true })).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('A pending approval blocks redirect and a restored queue waits for explicit resume', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    await holdStreams(page);
    const org = await mockWork(page);
    let pending = true;
    await page.route('**/api/chat/work-writes', route =>
        route.fulfill({
            json: {
                saved: true,
                mode: 'read',
                writable: false,
                batches: [],
                actions: pending ? [{ id: 'a', requestId: 'r', actionId: 'connection.create', status: 'pending' }] : [],
            },
        }),
    );
    const queue = await startQueued(page, org);
    await expect(queue.getByRole('button', { name: 'Redirect' })).toBeDisabled();
    await expect(queue).toContainText('Waiting for permissions or approval');
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expect(page.getByTestId('agent-composer').getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    await expect(queue).toContainText('New focus');
    pending = false;
    // Simulate an entirely new tab with no session storage. The server copy still needs confirmation.
    await page.evaluate(() => {
        for (const key of Object.keys(sessionStorage)) if (key.includes('work-queue')) sessionStorage.removeItem(key);
    });
    await page.reload();
    await expect(queue).toContainText('Queue paused');
    await expect(page.getByText('Reply to New focus', { exact: true })).toHaveCount(0);
    await queue.getByRole('button', { name: 'Resume queue' }).click();
    await expect(page.getByText('Reply to New focus', { exact: true })).toBeVisible();
    await expect(queue).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expectAppHealthy(appErrors);
});

test('Work can queue while waiting for the first token and keeps an unfinished draft across acceptance', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    const requests: string[] = [];
    const held = Promise.withResolvers<void>();
    await page.route('**/api/chat', async route => {
        const text = route.request().postDataJSON().messages.at(-1).parts[0].text;
        requests.push(text);
        if (requests.length === 1) await held.promise;
        const chunks = [
            { type: 'text-start', id: 'answer' },
            { type: 'text-delta', id: 'answer', delta: 'Answer to ' + text },
            { type: 'text-end', id: 'answer' },
        ];
        await route.fulfill({ contentType: 'text/event-stream', body: chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    const composer = page.getByTestId('agent-composer');
    const entry = composer.getByRole('textbox');
    await entry.fill('First request');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    await entry.fill('Queued before reply');
    await entry.press('Enter');
    await expect(page.getByTestId('work-queue')).toContainText('Queued before reply');
    await entry.fill('Unfinished draft');
    held.resolve();
    await expect(page.getByText('Answer to Queued before reply', { exact: true })).toBeVisible();
    await expect(entry).toHaveText('Unfinished draft');
    expect(requests).toEqual(['First request', 'Queued before reply']);
    await expectAppHealthy(appErrors);
});

test('Work offers editable document and dashboard prompts for a selected answer', async ({ page, appErrors }) => {
    const org = await mockWork(page);
    const messages = [
        { id: 'orders', role: 'user', parts: [{ type: 'text', text: 'Summarize orders' }] },
        { id: 'coffee-answer', role: 'assistant', parts: [{ type: 'text', text: 'London sold 27 coffees.' }] },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    const requests: unknown[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    const composer = page.getByTestId('agent-composer');
    const input = composer.getByRole('textbox');
    await input.fill('Include coffee sales.');
    await page.getByRole('button', { name: 'Create report from answer' }).click();
    await expect(input).toHaveText('Include coffee sales.');
    const layout = composer.getByRole('combobox', { name: 'Report layout' });
    await layout.click();
    await page.getByRole('option', { name: 'Document', exact: true }).click();
    await expect(input).toContainText('Create a new report based on the selected answer.');
    await layout.click();
    await page.getByRole('option', { name: 'Dashboard', exact: true }).click();
    await expect(input).not.toContainText('Create a new report');
    await expect(input).toContainText('Create a new dashboard based on the selected answer.');
    await expect(input).toContainText('Include coffee sales.');
    await expect(input).toBeFocused();
    await input.pressSequentially(' Include margin.');
    expect(requests).toHaveLength(0);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
        .poll(() => requests[0])
        .toMatchObject({
            chatId: session.id,
            sourceMessageId: 'coffee-answer',
            outputIntent: 'report',
            messages: expect.arrayContaining([
                expect.objectContaining({
                    role: 'user',
                    parts: [{ type: 'text', text: 'Create a new dashboard based on the selected answer.\nInclude coffee sales. Include margin.' }],
                }),
            ]),
        });
    await expectAppHealthy(appErrors);
});

test('Work fills a clarification, branches an old prompt without attachments and keeps its report version', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    const messages = [
        {
            id: 'which-day',
            role: 'user',
            parts: [{ type: 'text', text: 'Group orders by day' }],
            metadata: { references: [{ kind: 'report', id: 'sales', title: 'Coffee sales', version: 2, revision: 3 }], attachments: [{ id: 'private-file' }] },
        },
        {
            id: 'choice',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Choose a date.' }],
            metadata: {
                clarifications: [
                    { label: 'Order date', answer: '1' },
                    { label: 'Completion date', answer: '2' },
                ],
            },
        },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    const requests: unknown[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    const input = page.getByTestId('agent-composer').getByRole('textbox');
    await page.getByRole('button', { name: '2. Completion date' }).click();
    await expect(input).toHaveText('2');
    expect(requests).toHaveLength(0);
    await input.fill('');
    await page.getByRole('button', { name: 'Edit in a new Work' }).click();
    await expect(page.getByTestId('mention-chip')).toContainText('Coffee sales');
    await expect(input).toContainText('Group orders by day');
    await expect(page.getByText('Choose a date.', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
        .poll(() => requests[0])
        .toMatchObject({
            chatId: expect.not.stringMatching(session.id),
            branchFrom: { sessionId: session.id, messageId: 'which-day' },
            references: [{ id: 'sales', revision: 3 }],
        });
    expect(JSON.stringify(requests[0])).not.toContain('private-file');
    await expectAppHealthy(appErrors);
});

test('Work history locates saved SQL and restores a threshold by field after reload', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    await page.route('**/api/chat/search', route =>
        route.fulfill({
            json: {
                rows: [{ sessionId: session.id, title: 'Coffee orders', kind: 'sql', workId: 'query-work', querySession: 'coffee-query', snippet: 'SELECT revenue FROM sales' }],
            },
        }),
    );
    await page.route('**/api/works/query-work/snapshot', route =>
        route.fulfill({
            json: {
                data: {
                    snapshot: {
                        sessions: [
                            {
                                session: { sessionId: 'coffee-query', sqlText: 'SELECT revenue FROM sales', database: 'orders', status: 'success' },
                                queryResultSets: [{ columns: [{ name: 'revenue', type: 'number' }], rowCount: 30 }],
                                results: [Array.from({ length: 30 }, (_, i) => ({ revenue: i + 1 }))],
                            },
                        ],
                    },
                },
            },
        }),
    );
    await page.goto('/' + org + '/work');
    await page.getByRole('textbox', { name: /Search works and outputs/ }).fill('revenue');
    await page.getByTestId('work-history-results').getByRole('button').first().click();
    const preview = page.getByTestId('agent-query-preview');
    await expect(preview).toContainText('SELECT revenue FROM sales');
    await expect(page).toHaveURL(/querySession=coffee-query/);
    await preview.getByRole('button', { name: 'Conditional formatting' }).click();
    await preview.getByRole('spinbutton', { name: 'Threshold' }).fill('20');
    await preview.getByRole('button', { name: 'Highlight', exact: true }).click();
    await expect(preview.locator('td[data-highlighted]')).toHaveCount(5);
    await preview.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(preview.getByRole('cell', { name: '30', exact: true })).toHaveAttribute('data-highlighted', 'true');
    let copied = '';
    await page.exposeFunction('captureWorkCopy', (text: string) => {
        copied = text;
    });
    await page.evaluate(() => {
        const capture = (window as Window & { captureWorkCopy?: (text: string) => Promise<void> }).captureWorkCopy;
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: capture }, configurable: true });
    });
    await preview.getByTestId('work-result-tools').getByRole('button', { name: 'Copy results' }).click();
    await expect.poll(() => copied).toBe('revenue\n26\n27\n28\n29\n30');
    await preview.getByRole('button', { name: 'Generate a chart from this result' }).click();
    await expect(preview.locator('[data-chart-header]')).toBeVisible();
    const downloaded = page.waitForEvent('download');
    await preview.getByTestId('work-result-tools').getByRole('button', { name: 'Download CSV' }).click();
    const file = await downloaded;
    expect(await readFile(await file.path(), 'utf8')).toBe('revenue\n26\n27\n28\n29\n30');
    await page.reload();
    await expect(preview.getByRole('cell', { name: '21', exact: true })).toHaveAttribute('data-highlighted', 'true');
    await expect(preview.getByRole('cell', { name: '20', exact: true })).not.toHaveAttribute('data-highlighted', 'true');
    const access = await page.request.get('/api/organization/access');
    expect(access.ok()).toBe(true);
    const payload = await access.json();
    payload.data.access.permissions.exports = { run: false };
    await page.route('**/api/organization/access*', route => route.fulfill({ json: payload }));
    await page.reload();
    await expect(preview.getByRole('cell', { name: '21', exact: true })).toHaveAttribute('data-highlighted', 'true');
    await expect(preview.getByRole('button', { name: 'Download CSV' })).toHaveCount(0);
    await expect(preview.getByRole('button', { name: 'Copy results' })).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('Work locates the original prompt and regenerates a read-only answer without replacing history or the composer draft', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    const messages = [
        { id: 'original', role: 'user', parts: [{ type: 'text', text: 'How many orders?' }] },
        { id: 'answer', role: 'assistant', metadata: { userMessageId: 'original' }, parts: [{ type: 'text', text: 'Earlier answer' }] },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    const requests: unknown[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    await page.getByRole('button', { name: 'Original question' }).click();
    await expect(page).toHaveURL(/message=original/);
    const composer = page.getByTestId('agent-composer').getByRole('textbox');
    await composer.fill('My next question');
    await page.getByRole('button', { name: 'Regenerate answer' }).click();
    await expect
        .poll(() => requests[0])
        .toMatchObject({ regenerateMessageId: 'answer', writeChoice: { mode: 'read' }, outputIntent: 'answer', chatId: session.id, documentId: null });
    await expect(page.getByText('Earlier answer', { exact: true })).toBeVisible();
    await expect(composer).toHaveText('My next question');
    await expectAppHealthy(appErrors);
});

test('Work renders fenced SQL, JSON and unknown languages as code without turning inline labels or URLs in code into actions', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    const org = await mockWork(page);
    const messages = [
        {
            id: 'source',
            role: 'user',
            parts: [{ type: 'text', text: "Inspect this statement\n\n```sql\nSELECT 'dory://reports/not-a-link' AS code\n```\n\nKeep the surrounding prose." }],
        },
        {
            id: 'response',
            role: 'assistant',
            parts: [
                {
                    type: 'text',
                    text: 'The field is `order_code`.\n\n```json\n{"order_code":"AB-1"}\n```\n\n~~~customlang\nhttps://example.invalid/literal\n~~~\n\n```\nplain value\n```',
                },
            ],
        },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.goto('/' + org + '/work?chat=' + session.id);
    const code = page.locator('[data-dory-code-block]');
    await expect(code).toHaveCount(4);
    await expect(code.nth(0)).toHaveAttribute('data-dory-code-block', 'sql');
    await expect(code.nth(0)).toContainText("SELECT 'dory://reports/not-a-link' AS code");
    await expect(code.nth(1)).toHaveAttribute('data-dory-code-block', 'json');
    await expect(code.nth(1)).toContainText('AB-1');
    await expect(code.nth(2)).toContainText('https://example.invalid/literal');
    await expect(code.nth(3)).toContainText('plain value');
    await expect(code.getByRole('link')).toHaveCount(0);
    await expect(page.getByText('order_code', { exact: true })).toBeVisible();
    await expect(page.getByText('Keep the surrounding prose.', { exact: false })).toBeVisible();
    await expectAppHealthy(appErrors);
});

test('Work never restores a cancelled queue entry from an older tab after a refresh', async ({ page, appErrors }) => {
    test.setTimeout(120_000);
    await holdStreams(page);
    const org = await mockWork(page);
    let snapshot = { revision: 0, drafts: [] as { id: string; text: string }[] };
    let attempts = 0;
    await page.route('**/api/chat/turns/queue', route => {
        const { save } = route.request().postDataJSON();
        if (save) {
            attempts++;
            if (save.revision !== snapshot.revision) return route.fulfill({ status: 409 });
            snapshot = { revision: save.revision + 1, drafts: save.drafts };
        }
        return route.fulfill({ json: snapshot });
    });
    const panel = await startQueued(page, org);
    await expect.poll(() => snapshot.drafts.length).toBe(1);
    await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some(key => key.includes('work-queue') && key.endsWith(':acknowledged')))).toBe(true);
    snapshot = { revision: snapshot.revision + 1, drafts: [] };
    await page.reload();
    await expect(page.getByTestId('agent-composer').getByRole('textbox')).toBeVisible();
    await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes('work-queue')).length)).toBe(0);
    await expect(panel).toHaveCount(0);
    expect(attempts).toBe(1);
    await expectAppHealthy(appErrors);
});

test('Stopping a stream pauses its queue across a switch to a different Work', async ({ page, appErrors }) => {
    await holdStreams(page);
    const org = await mockWork(page);
    const other = { ...session, id: 'another', title: 'Another Work' };
    await page.route('**/api/data-agent', route => route.fulfill({ json: { sessions: [session, other], connections: [], models: [] } }));
    await page.route('**/api/chat/session/another', route => route.fulfill({ json: { code: 0, data: { session: other, messages: [] } } }));
    await page.route('**/api/chat/turns/queue', route => {
        if (route.request().postDataJSON().sessionId !== other.id) return route.fallback();
        return route.fulfill({ json: { revision: 0, drafts: [] } });
    });
    const panel = await startQueued(page, org);
    const composer = page.getByTestId('agent-composer');
    await composer.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(panel).toContainText('Queue paused');
    await expect(panel.getByRole('button', { name: 'Resume queue' })).toBeEnabled();
    await page.goto('/' + org + '/work?chat=' + other.id);
    await expect(composer.getByRole('textbox')).toBeVisible();
    await expect(panel).toHaveCount(0);
    await page.goto('/' + org + '/work?chat=' + session.id);
    await expect(panel).toContainText('Queue paused');
    await expect(panel).toContainText('New focus');
    await expect(page.getByText('Reply to New focus')).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('Work checks permissions again before a queued question and waits for confirmation if they changed', async ({ page, appErrors }) => {
    await holdStreams(page);
    const org = await mockWork(page);
    const panel = await startQueued(page, org);
    const access = await page.request.get('/api/organization/access');
    expect(access.ok()).toBe(true);
    const payload = await access.json();
    payload.data.access.sourceScope = { read: [], write: [] };
    await page.route('**/api/organization/access*', route => route.fulfill({ json: payload }));
    await page.evaluate(() => window.dispatchEvent(new Event('finish-reply')));
    await expect(panel).toContainText('Context changed');
    await expect(panel).toContainText('New focus');
    await expect(page.getByText('Reply to New focus')).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('Work resources identify the referenced report, chart, table, attachment and truncated results', async ({ page, appErrors }) => {
    const org = await mockWork(page);
    const messages = [
        {
            id: 'report-request',
            role: 'user',
            parts: [
                { type: 'text', text: 'Analyze sales' },
                { type: 'file', filename: 'coffees.csv', mediaType: 'text/csv', url: 'data:text/csv,id%0A42' },
            ],
            metadata: {
                references: [
                    { kind: 'report', id: 'sales', title: 'Sales', version: 2, revision: 3, visualTitle: 'Revenue by city', visualId: 'city' },
                    { kind: 'table', connectionId: 'warehouse', database: 'orders', schema: 'public', table: 'sales', title: 'sales' },
                ],
            },
        },
        {
            id: 'result',
            role: 'assistant',
            parts: [
                {
                    type: 'tool-sqlRunner',
                    state: 'output-available',
                    toolCallId: 'tool-1',
                    input: { sql: 'SELECT 1' },
                    output: { type: 'sql-result', ok: true, truncated: true, previewRows: [{ id: 1 }], columns: [{ name: 'id', type: 'INTEGER' }] },
                },
                { type: 'text', text: 'First row only.' },
            ],
        },
    ];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.goto('/' + org + '/work?chat=' + session.id);
    await expect(page.getByText('First row only.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Work resources', exact: true }).click();
    const summary = page.getByTestId('work-context-summary');
    for (const label of ['Sales · v2 · Revenue by city', 'warehouse / orders / public / sales', 'Data sources · Auto', 'coffees.csv', 'Results may be truncated.'])
        await expect(summary).toContainText(label);
    await expectAppHealthy(appErrors);
});

test('Work shows SQL and parameters separately without executing an outstanding write proposal', async ({ page, appErrors }) => {
    const org = await mockWork(page);
    const sql = 'UPDATE sales SET quantity = ? WHERE id = ?';
    const messages = [{ id: 'proposal', role: 'assistant', metadata: { requestId: 'r' }, parts: [{ type: 'text', text: 'Please check the update.' }] }];
    await page.route('**/api/chat/session/conversation-fixture', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.route('**/api/chat/work-writes', route =>
        route.fulfill({
            json: {
                saved: true,
                mode: 'ask',
                writable: true,
                actions: [],
                batches: [
                    {
                        id: 'approval',
                        requestId: 'r',
                        status: 'pending',
                        connection: 'Orders',
                        database: 'main',
                        steps: [{ kind: 'update', table: 'sales', sql, params: [2, 42] }],
                    },
                ],
            },
        }),
    );
    await page.goto('/' + org + '/work?chat=' + session.id);
    const batch = page.getByTestId('work-write-batch');
    await batch.locator('summary').click();
    await expect(batch.locator('[data-dory-code-block="sql"]')).toContainText(sql);
    await expect(batch.locator('[data-dory-code-block="json"]')).toContainText(/2,\s*42/);
    await expectAppHealthy(appErrors);
});

test('Reopening a disconnected Work recovers the original result after a lost read without submitting another question', async ({ page, appErrors }) => {
    const org = await mockWork(page);
    const saved = [
        { id: 'prompt', role: 'user', parts: [{ type: 'text', text: 'Find Hangzhou net receipts' }] },
        { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Hangzhou received 42' }] },
    ];
    let complete = false,
        reads = 0,
        submissions = 0;
    await page.route('**/api/chat', route => {
        submissions++;
        return route.fulfill({ status: 409 });
    });
    await page.route('**/api/chat/session/conversation-fixture', route => {
        if (complete && ++reads === 1) return route.fulfill({ status: 503, json: { code: 503 } });
        return route.fulfill({ json: { code: 0, data: { session, messages: complete ? saved : saved.slice(0, 1) } } });
    });
    await page.route('**/api/chat/turns', route =>
        route.fulfill({
            json: {
                turn: {
                    requestId: 'request',
                    messageId: 'prompt',
                    ordinal: 1,
                    status: complete ? 'completed' : 'running',
                    responseId: complete ? 'reply' : null,
                    approval: false,
                    steerable: false,
                },
            },
        }),
    );
    await page.goto('/' + org + '/work?chat=' + session.id);
    await expect(page.getByText('Find Hangzhou net receipts', { exact: true })).toBeVisible();
    await expect(page.getByText(/conversation is still running/)).toBeVisible();
    complete = true;
    await expect(page.getByText('Hangzhou received 42', { exact: true })).toBeVisible();
    await expect(page.getByText('Find Hangzhou net receipts', { exact: true })).toHaveCount(1);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(submissions).toBe(0);
    await expectAppHealthy(appErrors);
});

test('Work offers an explicit business correction only after completion and saves only edited text', async ({ page, appErrors }) => {
    test.setTimeout(120000);
    const org = await mockWork(page);
    const {
        data: { access },
    } = await (await page.request.get('/api/organization/access')).json();
    const calls: unknown[] = [];
    let replies = 0;
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId === 'knowledge.readMemory') return route.fulfill({ json: { ok: true, data: null } });
        if (actionId === 'knowledge.saveMemory') {
            calls.push(input);
            return route.fulfill({ json: { ok: true, data: { ...input, revision: 1 } } });
        }
        return route.fallback();
    });
    await page.route('**/api/chat', route => {
        replies++;
        const chunks = [
            { type: 'start', messageId: 'reply-' + replies },
            { type: 'text-start', id: 'response' },
            { type: 'text-delta', id: 'response', delta: 'I will use this rule.' },
            { type: 'text-end', id: 'response' },
            { type: 'finish', finishReason: 'stop' },
            {
                type: 'data-memory',
                transient: true,
                data: {
                    userId: access.userId,
                    organizationId: access.organizationId,
                    messageId: 'reply-' + replies,
                    connectionId: 'conn-1',
                    suggestion: { connectionId: 'conn-1', key: 'rule-' + replies, text: replies === 1 ? 'Revenue must deduct refunds' : 'We exclude test orders', revision: null },
                },
            },
        ];
        return route.fulfill({ contentType: 'text/event-stream', body: chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/' + org + '/work?chat=' + session.id);
    const entry = page.getByTestId('agent-composer').getByRole('textbox');
    await entry.fill('Revenue must deduct refunds');
    await entry.press('Enter');
    const hint = page.getByTestId('memory-suggestion');
    await expect(hint).toContainText('Revenue must deduct refunds');
    await hint.getByRole('button', { name: 'Just this time' }).click();
    await expect(hint).toHaveCount(0);
    expect(calls).toHaveLength(0);
    await entry.fill('We exclude test orders');
    await entry.press('Enter');
    await expect(hint).toContainText('We exclude test orders');
    await hint.getByRole('button', { name: 'Edit' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save to personal memory' });
    await dialog.getByRole('textbox').fill('Exclude test orders from revenue.');
    expect(calls).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Save to personal memory' }).click();
    await expect(hint).toHaveCount(0);
    expect(calls).toEqual([expect.objectContaining({ connectionId: 'conn-1', contentText: 'Exclude test orders from revenue.', expectedRevision: null, origin: 'suggestion' })]);
    expect(replies).toBe(2);
    await expectAppHealthy(appErrors);
});
