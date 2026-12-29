import { openDataSources } from './helpers/navigation';
import { expect, type Page } from '@playwright/test';

import { test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

const connection = createWorkbenchConnection();
const answer = 'February net revenue was 160,000 and order count was 350.';
const now = '2026-10-22T10:00:00.000Z';
const session = {
    id: 'analysis-chat',
    title: 'Monthly net revenue and orders',
    type: 'global',
    connectionId: connection.connection.id,
    createdAt: now,
    updatedAt: now,
    lastMessageAt: now,
};

async function openAnalysis(
    page: Page,
    failed = false,
    legacy = false,
    options: { serverOnly?: boolean; sourceUrl?: string; noMatches?: boolean; replyAfterFailure?: boolean; interleaved?: boolean; reportFailure?: 'legacy' | 'current' } = {},
) {
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    await page.route('**/api/chat/work-writes', route => route.fulfill({ json: { mode: 'read', writable: false, allowFull: false, batches: [], actions: [] } }));
    await page.route('**/api/actions/execute', async route => {
        const body = route.request().postDataJSON() as { actionId: string; input?: { connectionId?: string } };
        if (body.actionId.startsWith('schema.') && body.input?.connectionId === connection.connection.id) {
            await route.fulfill({
                json: {
                    ok: true,
                    data: { databases: [{ value: 'main', label: 'main' }], schemas: [], tables: [], views: [] },
                    execution: { actionId: body.actionId, runId: 'schema-test', startedAt: now, finishedAt: now },
                },
            });
            return;
        }
        await route.fallback();
    });
    await page.route('**/api/chat/sessions*', route => route.fulfill({ json: { code: 0, data: { sessions: [session] } } }));
    await page.route('**/api/chat/session/*', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Analyze monthly net revenue and order count' }] },
                        {
                            id: 'msg_turn-1',
                            role: 'assistant',
                            ...(legacy
                                ? {}
                                : {
                                      metadata: {
                                          agentRunId: 'run-1',
                                          requestId: 'turn-1',
                                          ...(options.reportFailure === 'legacy'
                                              ? { responseError: 'Create and save the requested report before completing this turn.', finishReason: 'error' }
                                              : options.reportFailure === 'current'
                                                ? { reportSave: { status: 'failed', error: 'Storage unavailable' }, finishReason: 'stop' }
                                                : {}),
                                      },
                                  }),
                            parts: options.serverOnly
                                ? [
                                      { type: 'text', text: answer },
                                      ...(options.sourceUrl ? [{ type: 'source-url', sourceId: 'net-sales', title: 'Revenue policy', url: options.sourceUrl }] : []),
                                  ]
                                : [
                                      { type: 'text', text: 'I will read the business definition before analyzing the results.' },
                                      { type: 'reasoning', text: 'Check the approved net revenue definition.' },
                                      {
                                          type: 'tool-read_asset',
                                          toolCallId: 'read',
                                          state: 'output-available',
                                          input: { ref: 'dory://knowledge/model' },
                                          output: {
                                              ok: true,
                                              asset: { title: 'Net revenue definition', revision: 'revision-1', deepLink: '/knowledge/model' },
                                              content: { definition: 'Revenue after refunds' },
                                              citation: { revision: 'revision-1' },
                                          },
                                      },
                                      ...(options.interleaved ? [{ type: 'text', text: 'The definition is confirmed. I will query the data next.' }] : []),
                                      ...(!legacy
                                          ? [
                                                {
                                                    type: 'tool-sqlRunner',
                                                    toolCallId: 'sql',
                                                    state: 'output-available',
                                                    input: { sql: 'SELECT month, revenue FROM monthly', database: 'main' },
                                                    output: {
                                                        type: 'sql-result',
                                                        ok: true,
                                                        sql: 'SELECT month, revenue FROM monthly',
                                                        database: 'main',
                                                        rowCount: 2,
                                                        previewRows: [
                                                            { month: 'January', revenue: 180000 },
                                                            { month: 'February', revenue: 160000 },
                                                        ],
                                                        columns: [
                                                            { name: 'month', type: 'text' },
                                                            { name: 'revenue', type: 'numeric' },
                                                        ],
                                                        sessionId: 'sql-1',
                                                        artifactIds: ['artifact-1'],
                                                    },
                                                },
                                            ]
                                          : []),
                                      ...(!legacy
                                          ? [
                                                {
                                                    type: 'tool-chartBuilder',
                                                    toolCallId: 'chart',
                                                    state: 'output-available',
                                                    input: { chartType: 'line', xKey: 'month' },
                                                    output: {
                                                        type: 'chart',
                                                        chartType: 'line',
                                                        title: 'Monthly revenue comparison',
                                                        xKey: 'month',
                                                        yKeys: [{ key: 'revenue', label: 'Revenue' }],
                                                        data: [
                                                            { month: 'January', revenue: 180000 },
                                                            { month: 'February', revenue: 160000 },
                                                        ],
                                                    },
                                                },
                                            ]
                                          : []),
                                      ...(legacy
                                          ? []
                                          : [
                                                {
                                                    type: 'tool-finishAnalysis',
                                                    toolCallId: 'finish',
                                                    state: failed ? 'output-error' : 'output-available',
                                                    input: { finalAnswer: answer },
                                                    ...(failed ? { errorText: 'Summary save failed' } : { output: { ok: true, finalAnswer: answer } }),
                                                },
                                            ]),
                                      ...(options.replyAfterFailure
                                          ? [{ type: 'text', text: 'The query result is available, but saving the conclusion failed. Please retry in a new turn.' }]
                                          : !failed
                                            ? [{ type: 'text', text: answer }]
                                            : []),
                                  ],
                        },
                    ],
                },
            },
        }),
    );
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1]!;
    const event = {
        eventId: 'search-1',
        toolName: 'dory_search_assets',
        status: failed ? 'error' : 'success',
        createdAt: now,
        inputSummary: { requestId: 'turn-1', activitySource: 'automatic', query: 'monthly net revenue and orders' },
        outputSummary: {
            resultCount: options.noMatches ? 0 : 1,
            candidates: options.noMatches
                ? []
                : [{ ref: 'dory://knowledge/model', title: 'Net revenue definition', summary: 'Revenue after refunds', deepLink: '/knowledge/model' }],
        },
        errorMessage: failed ? 'Knowledge temporarily unavailable' : null,
    };
    await page.route('**/api/chat/run-activity*', route =>
        route.fulfill({
            json: {
                work: { workId: 'run-1', status: failed ? 'error' : 'completed', metadata: { chatTurn: { requestId: 'turn-1', summarySaved: !failed, responseSaved: !failed } } },
                events: [
                    event,
                    event,
                    ...['Commerce', 'Operations'].map((title, index) => ({
                        eventId: `context-${index}`,
                        toolName: 'semantic_model_context',
                        status: 'success',
                        createdAt: now,
                        inputSummary: { requestId: 'turn-1', knowledgeModelId: `model-${index}` },
                        outputSummary: { title, modelRevision: `revision-model-${index}`, deepLink: `/knowledge/model-${index}` },
                    })),
                    ...[
                        {
                            eventId: 'read-event',
                            toolName: 'dory_read_asset',
                            id: 'read',
                            outputSummary: { title: 'Net revenue definition', revision: 'revision-1', deepLink: '/knowledge/model' },
                        },
                        { eventId: 'sql-event', toolName: 'dory_run_readonly_sql', id: 'sql', outputSummary: { sessionId: 'sql-1', rowCount: 2 } },
                        { eventId: 'chart-event', toolName: 'chartBuilder', id: 'chart', outputSummary: { chartType: 'line' } },
                        { eventId: 'finish-event', toolName: 'dory_finish_work', id: 'finish', outputSummary: {} },
                    ].map(item => ({
                        ...item,
                        createdAt: now,
                        status: item.id === 'finish' && failed ? 'error' : 'success',
                        errorMessage: item.id === 'finish' && failed ? 'Summary save failed' : null,
                        inputSummary: { requestId: 'turn-1', ...(!options.serverOnly ? { toolCallId: item.id } : {}) },
                    })),
                ],
                runHref: `/${organization}/agent-runs/run-1`,
                workspaceHref: `/${organization}/${connection.connection.id}/sql-console?workId=run-1`,
            },
        }),
    );
    await page.route('**/api/works/run-1/snapshot', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    snapshot: {
                        sessions: [
                            {
                                session: { sessionId: 'sql-1', sqlText: 'SELECT month, revenue FROM monthly', database: 'main', status: 'success' },
                                queryResultSets: [
                                    {
                                        rowCount: 2,
                                        columns: [
                                            { name: 'month', type: 'text' },
                                            { name: 'revenue', type: 'numeric' },
                                        ],
                                    },
                                ],
                                results: [
                                    [
                                        { month: 'January', revenue: 180000 },
                                        { month: 'February', revenue: 160000 },
                                    ],
                                ],
                            },
                        ],
                    },
                },
            },
        }),
    );
    await page.evaluate(value => localStorage.setItem('currentConnection', JSON.stringify(value)), connection);
    await page.goto(`/${organization}/${connection.connection.id}/chatbot`);
    if (!legacy) await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
}

test('chat loads suggestions only for databases listed by the current connection', async ({ page }) => {
    const duckdb = { ...connection, connection: { ...connection.connection, type: 'duckdb', engine: 'duckdb', database: null } };
    const requested: string[] = [];
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        switch (actionId) {
            case 'connection.list':
                return route.fulfill({ json: { ok: true, data: { connections: [duckdb] } } });
            case 'connection.connect':
                return route.fulfill({ json: { ok: true, data: { connectionId: duckdb.connection.id, status: 'Connected' } } });
            case 'schema.listDatabases':
                return route.fulfill({ json: { ok: true, data: { databases: ['sec_financials', 'attached'].map(value => ({ label: value, value })) } } });
            case 'schema.get':
                requested.push(input.database);
                return route.fulfill({ json: { ok: true, data: { schema: {} } } });
            default:
                return route.fallback();
        }
    });
    await page.route('**/api/chat/sessions*', route => route.fulfill({ json: { code: 0, data: { sessions: [] } } }));
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.evaluate(record => {
        localStorage.setItem('currentConnection', JSON.stringify(record));
        localStorage.setItem('activeDatabaseByConnection', JSON.stringify({ [record.connection.id]: 'main' }));
    }, duckdb);
    await page.goto(`/${organization}/${duckdb.connection.id}/chatbot`);
    await expect.poll(() => requested).toEqual(['sec_financials']);
    await page.getByRole('combobox').filter({ hasText: 'sec_financials' }).click();
    await page.getByRole('option', { name: 'attached' }).click();
    await expect.poll(() => requested).toEqual(['sec_financials', 'attached']);
});

test('a saved chat without run history can send a suggested follow-up', async ({ page }) => {
    await openAnalysis(page);
    await page.unroute('**/api/chat/run-activity*');
    const question = '想对比百度 vs 阿里/腾讯 2024 年 Q2 盈利能力？';
    const suggestion = `🆚 ${question} → 支持多公司横向分析；`;
    await page.route('**/api/chat/session/*', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        {
                            id: 'historical-answer',
                            role: 'assistant',
                            metadata: { agentRunId: 'absent-historical-run', requestId: 'historical-turn' },
                            parts: [
                                { type: 'reasoning', text: 'Read the financial statements.' },
                                { type: 'text', text: `### 结果\n- 普通列表项\n\n### 下一步行动建议（请直接选择）：\n- 🆚 **${question}** → 支持多公司横向分析；\n- 比较两家公司` },
                            ],
                        },
                    ],
                },
            },
        }),
    );
    const activity = page.waitForResponse(response => response.url().includes('/api/chat/run-activity?workId=absent-historical-run'));
    await page.reload();
    expect((await activity).status()).toBe(200);
    const process = page.getByTestId('chat-analysis-process');
    await process.locator(':scope > button').click();
    await expect(process).not.toContainText('Could not load analysis activity');
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toHaveCount(0);
    await expect(page.getByText('普通列表项', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '普通列表项' })).toHaveCount(0);

    await page.route('**/api/chat', route => route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' }));
    const sent = page.waitForRequest(request => request.url().endsWith('/api/chat') && request.method() === 'POST');
    await page.getByRole('button', { name: suggestion }).click();
    const payload = (await sent).postDataJSON();
    expect(payload.chatId).toBe(session.id);
    expect(payload.connectionId).toBe(connection.connection.id);
    const prompt = '我想对比百度 vs 阿里/腾讯 2024 年 Q2 盈利能力。';
    expect(payload.messages.at(-1).parts[0].text).toBe(prompt);
    await expect(page.getByText(prompt, { exact: true })).toBeVisible();
});

test('a saved datasource write shows its receipt once without an empty process or stale notice', async ({ page }) => {
    await openAnalysis(page);
    const notice = 'The change was submitted for approval. It had not run at submission. Review the Work card for its current status.';
    const sql = 'INSERT INTO "main"."approval_check" ("id", "note") VALUES (?, ?)';
    const batch = {
        id: 'receipt',
        requestId: 'turn-1',
        connection: 'Dory SDK 492',
        database: 'main',
        status: 'success',
        steps: [{ kind: 'insert', table: '"main"."approval_check"', sql, params: [555, 'approved-555'], status: 'success', affected: 1 }],
    };
    await page.route('**/api/chat/work-writes', route => route.fulfill({ json: { mode: 'ask', writable: true, allowFull: true, batches: [batch], actions: [] } }));
    await page.route('**/api/chat/session/*', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Insert a test row into approval_check' }] },
                        {
                            id: 'msg_turn-1',
                            role: 'assistant',
                            metadata: { agentRunId: 'run-1', requestId: 'turn-1' },
                            parts: [
                                { type: 'tool-workWrite', toolCallId: 'write', state: 'output-available', input: {}, output: { id: batch.id, status: 'pending' } },
                                { type: 'text', text: notice },
                            ],
                        },
                    ],
                },
            },
        }),
    );
    await page.route('**/api/chat/run-activity*', route =>
        route.fulfill({
            json: {
                work: { workId: 'run-1', status: 'completed' },
                events: [{ eventId: 'write_receipt', toolName: 'workWrite', status: 'success', inputSummary: { batchId: batch.id } }],
                progress: [{ id: 'final', kind: 'text', phase: 'final', text: notice }],
                runHref: '/agent-runs/run-1',
            },
        }),
    );
    const activity = page.waitForResponse(response => response.url().includes('/api/chat/run-activity'));
    await page.reload();
    await activity;
    const trace = page.getByTestId('work-write-batch');
    await expect(trace).toHaveCount(1);
    const toggle = trace.getByRole('button', { name: 'Inserted 1 row into main.approval_check' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('chat-analysis-process')).toHaveCount(0);
    await expect(page.getByTestId('chat-tool-activity')).toHaveCount(0);
    await expect(page.getByText(notice)).toHaveCount(0);
    await toggle.click();
    await expect(trace.getByTestId('trace-sql').locator('code')).toHaveText(sql);
    await expect(trace.locator('[aria-expanded]')).toHaveCount(1);
});

test('chat replays Knowledge activities and the saved final answer after refresh', async ({ page, appErrors }, testInfo) => {
    await openAnalysis(page);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const process = page.getByTestId('chat-analysis-process');
    const response = page.getByTestId('chat-response-timeline');
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue in SQL workspace' })).toBeVisible();
    await expect(process.getByRole('link')).toHaveCount(0);
    await expect(response.locator('.recharts-wrapper')).toBeVisible();
    await expect(page.getByText(answer, { exact: true })).toHaveCount(1);
    await expect(page.getByText('Read Knowledge source', { exact: true })).not.toBeVisible();
    await expect(page.getByText('I will read the business definition before analyzing the results.', { exact: true })).toBeVisible();
    const beforeAnswer = await page
        .getByText(answer, { exact: true })
        .evaluate(element => Boolean(document.querySelector('[data-testid="chat-analysis-process"]')!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    expect(beforeAnswer).toBe(true);
    // Both the persisted activity and the original tool details share this disclosure.
    await process.locator(':scope > button').click();
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Searched Knowledge', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Loaded business definitions', { exact: true })).toHaveCount(1);
    await expect(process.locator('article')).toHaveCount(0);
    await expect(response.locator('[data-tool-name="sqlRunner"]')).toHaveCount(1);
    await expect(response.locator('[data-tool-name="read_asset"]')).toHaveCount(1);
    await expect(response.locator('[data-tool-name="finishAnalysis"]')).toHaveCount(1);
    const searchBeforeRead = await response
        .locator('[data-tool-name="search_assets"]')
        .evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('[data-tool-name="read_asset"]')!) & Node.DOCUMENT_POSITION_FOLLOWING));
    expect(searchBeforeRead).toBe(true);
    await response.getByRole('button', { name: /Loaded business definitions/ }).click();
    await expect(response.getByText('Commerce', { exact: true })).toBeVisible();
    await expect(response.getByText('Operations', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toHaveAttribute('href', /\/agent-runs\/run-1$/);
    await expect(page.getByRole('link', { name: 'Continue in SQL workspace' })).toBeVisible();
    expect(
        await page
            .getByRole('link', { name: 'View Agent Run' })
            .evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('[data-tool-name="finishAnalysis"]')!) & Node.DOCUMENT_POSITION_PRECEDING)),
    ).toBe(true);
    await response.getByRole('button', { name: /Read Knowledge source/ }).click();
    await expect(page.getByText('Net revenue definition', { exact: true })).toBeVisible();
    await expect(page.getByText('Source revision · revision-1', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('tool-activity-expanded.png'), fullPage: true });
    await process.locator(':scope > button').click();
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue in SQL workspace' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('chat-analysis.png'), fullPage: true });
    await page.reload();
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect(page.getByTestId('chat-analysis-process').locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue in SQL workspace' })).toBeVisible();
    await expect(page.getByText('Read Knowledge source', { exact: true })).not.toBeVisible();
    await page.getByTestId('chat-analysis-process').locator(':scope > button').click();
    expect(
        await page
            .getByTestId('chat-response-timeline')
            .locator('[data-tool-name="search_assets"]')
            .evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('[data-tool-name="read_asset"]')!) & Node.DOCUMENT_POSITION_FOLLOWING)),
    ).toBe(true);
    expect(appErrors.filter(error => !/posthog/i.test(error))).toEqual([]);
});

test('failed finalization preserves the answer and clearly marks incomplete conclusions', async ({ page }) => {
    await openAnalysis(page, true);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect(page.getByText('Conclusions are not fully saved.', { exact: false })).toBeVisible();
    await expect(page.getByText('No matching Knowledge', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('chat-analysis-process').locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('chat-analysis-process').locator(':scope > button').click();
    const search = page.getByTestId('chat-response-timeline').locator('[data-tool-name="search_assets"]');
    await expect(search.getByText('Failed', { exact: true })).toBeVisible();
    await search.getByRole('button').click();
    await expect(search.getByRole('status')).toContainText('temporary failure');
    await search.getByText('Show raw details', { exact: true }).click();
    await expect(search).toContainText('Knowledge temporarily unavailable');
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
});

test('historical chats fold tool steps above the final text without requiring a Run', async ({ page }) => {
    await openAnalysis(page, false, true);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const process = page.getByTestId('chat-analysis-process');
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('Read Knowledge source', { exact: true })).not.toBeVisible();
    await process.locator(':scope > button').click();
    await expect(page.getByText('Read Knowledge source', { exact: true })).toBeVisible();
});

test('chatbot previews saved sources and streaming links without leaving the conversation', async ({ page, context }) => {
    const sourceUrl = 'https://finance.example.test/revenue';
    await page.route(sourceUrl, route => route.fulfill({ contentType: 'text/html', body: '<p>Net sales after refunds</p>' }));
    await openAnalysis(page, false, true, { serverOnly: true, sourceUrl });
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const original = page.url();
    const prompt = 'Show the run for this analysis';
    const input = page.getByRole('textbox').last();
    await input.fill(prompt);
    await page.getByRole('button', { name: /Used 1 sources/ }).click();
    const source = page.getByRole('link', { name: 'Revenue policy' });
    await source.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.frameLocator('iframe').getByText('Net sales after refunds')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(source).toBeFocused();
    await expect(input).toHaveText(prompt);
    await expect(page).toHaveURL(original);

    // Hold the response open until the user closes the preview. A buffered
    // fixture would only exercise the completed message renderer.
    await page.evaluate(() => {
        const originalFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            const url = input instanceof Request ? input.url : input;
            if (new URL(url, location.origin).pathname !== '/api/chat' || init?.method !== 'POST') return originalFetch(input, init);
            const encoder = new TextEncoder();
            const stream = new ReadableStream({
                start(controller) {
                    const send = (chunk: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
                    send({ type: 'start', messageId: 'open-turn' });
                    send({ type: 'start-step' });
                    send({ type: 'text-start', id: 'progress' });
                    send({ type: 'text-delta', id: 'progress', delta: 'Inspect [Monthly run](dory://agent-runs/run-1) for details.' });
                    window.addEventListener(
                        'finish-chat-reply',
                        () => {
                            send({ type: 'text-delta', id: 'progress', delta: ' Review complete.' });
                            send({ type: 'text-end', id: 'progress' });
                            send({ type: 'finish-step' });
                            send({ type: 'finish', finishReason: 'stop' });
                            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                            controller.close();
                        },
                        { once: true },
                    );
                },
            });
            return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } });
        };
    });
    await input.press('Enter');
    const run = page.getByRole('link', { name: 'Monthly run' });
    await run.click();
    await expect(dialog.getByRole('link', { name: 'View run' })).toHaveAttribute('href', /agent-runs\/run-1$/);
    await page.keyboard.press('Escape');
    await expect(run).toBeFocused();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-chat-reply')));
    await expect(page.getByText('Review complete.', { exact: false })).toBeVisible();
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(original);
    expect(context.pages()).toHaveLength(1);
});

test('running steps remain visible and collapse automatically when the answer finishes', async ({ page }) => {
    await openAnalysis(page);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    let eventRequests = 0;
    let includeEvent = false;
    let finished = false;
    await page.route('**/api/chat/run-activity*', async route => {
        if (new URL(route.request().url()).searchParams.get('requestId') !== 'turn-2') return route.fallback();
        if (includeEvent) eventRequests++;
        await route.fulfill({
            json: {
                work: { workId: 'run-1', status: finished ? 'completed' : 'active', metadata: { chatTurn: { requestId: 'turn-2' } } },
                events: includeEvent
                    ? [{ eventId: 'late-read', toolName: 'dory_read_asset', status: 'running', inputSummary: { requestId: 'turn-2', toolCallId: 'stream-read' } }]
                    : [],
                runHref: '/agent-runs/run-1',
                workspaceHref: '/sql-console',
            },
        });
    });
    await page.evaluate(() => {
        const fetchOriginal = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            if (!new URL(url, location.origin).pathname.endsWith('/api/chat') || init?.method !== 'POST') return fetchOriginal(input, init);
            await new Promise<void>(resolve => window.addEventListener('start-chat-reply', () => resolve(), { once: true }));
            const encoder = new TextEncoder();
            const stream = new ReadableStream({
                start(controller) {
                    const send = (chunk: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
                    send({ type: 'start', messageId: 'streamed-turn', messageMetadata: { agentRunId: 'run-1', requestId: 'turn-2' } });
                    send({ type: 'start-step' });
                    send({ type: 'text-start', id: 'progress' });
                    send({ type: 'text-delta', id: 'progress', delta: 'Checking the relevant business definitions.' });
                    send({ type: 'text-end', id: 'progress' });
                    send({ type: 'tool-input-available', toolCallId: 'stream-read', toolName: 'read_asset', input: { ref: 'dory://knowledge/model' } });
                    (window as unknown as { finishControlledAnalysis: () => void }).finishControlledAnalysis = () => {
                        send({
                            type: 'tool-output-available',
                            toolCallId: 'stream-read',
                            output: { ok: true, asset: { title: 'Net revenue definition', revision: 'v1', deepLink: '/knowledge/model' } },
                        });
                        send({ type: 'finish-step' });
                        send({ type: 'start-step' });
                        send({
                            type: 'tool-input-available',
                            toolCallId: 'stream-finish',
                            toolName: 'finishAnalysis',
                            input: { finalAnswer: 'The follow-up analysis is complete.' },
                        });
                        send({ type: 'tool-output-available', toolCallId: 'stream-finish', output: { ok: true, finalAnswer: 'The follow-up analysis is complete.' } });
                        send({ type: 'finish-step' });
                        send({ type: 'finish', finishReason: 'stop' });
                        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                        controller.close();
                    };
                },
            });
            return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } });
        };
    });
    await page.getByRole('textbox').last().fill('Compare the previous two months');
    await page.getByRole('textbox').last().press('Enter');
    const process = page.getByTestId('chat-analysis-process').last();
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'true');
    const pending = process.getByTestId('work-response-pending');
    await expect(pending).toContainText('Working for');
    const spinner = await pending.locator('svg[role=status]').elementHandle();
    if (!spinner) throw new Error('Missing running indicator');
    await page.evaluate(() => window.dispatchEvent(new Event('start-chat-reply')));
    await expect(page.getByText('Checking the relevant business definitions.', { exact: true })).toBeVisible();
    expect(await spinner.evaluate(node => node.isConnected)).toBe(true);
    await expect(page.getByTestId('work-response-pending')).toHaveCount(1);
    const readRow = process.locator('[data-tool-name="read_asset"]');
    await readRow.getByRole('button', { name: /Read Knowledge source/ }).click();
    includeEvent = true;
    await expect.poll(() => eventRequests).toBeGreaterThan(0);
    await expect(readRow).toHaveCount(1);
    await expect(readRow.getByRole('button', { name: /Read Knowledge source/ })).toHaveAttribute('aria-expanded', 'true');
    finished = true;
    await page.evaluate(() => (window as unknown as { finishControlledAnalysis: () => void }).finishControlledAnalysis());
    await expect(page.getByText('The follow-up analysis is complete.', { exact: true })).toBeVisible();
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('Checking the relevant business definitions.', { exact: true })).not.toBeVisible();
});

test('Knowledge no matches and search failure use distinct tool statuses', async ({ page }) => {
    await openAnalysis(page, false, false, { noMatches: true });
    const process = page.getByTestId('chat-analysis-process');
    await process.locator(':scope > button').click();
    const search = page.getByTestId('chat-response-timeline').locator('[data-tool-name="search_assets"]');
    await expect(search.getByText('No matches', { exact: true })).toBeVisible();
    await search.getByRole('button').click();
    await expect(search.getByText('No matching Knowledge', { exact: true })).toBeVisible();
    await expect(search.getByText('Search: monthly net revenue and orders', { exact: true })).toBeVisible();
});

test('local Codex events replay as compact tools and SQL details load on demand', async ({ page }) => {
    let snapshotRequests = 0;
    page.on('request', request => {
        if (request.url().endsWith('/api/works/run-1/snapshot')) snapshotRequests++;
    });
    await openAnalysis(page, false, false, { serverOnly: true });
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const process = page.getByTestId('chat-analysis-process');
    await process.locator(':scope > button').click();
    await expect(process.getByTestId('chat-tool-activity')).toHaveCount(6);
    await expect(process.locator('details, summary')).toHaveCount(0);
    await expect(process.locator('[data-slot="trace"]').first()).toBeVisible();
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (value: string) => {
                    document.body.dataset.clipboard = value;
                },
            },
        });
    });
    expect(snapshotRequests).toBe(0);
    const sql = process.locator('[data-tool-name="sqlRunner"]');
    await sql.getByRole('button', { name: /Query data/ }).click();
    await expect(sql.getByRole('cell', { name: 'January', exact: true })).toBeVisible();
    const block = sql.getByTestId('trace-sql');
    const statement = 'SELECT month, revenue FROM monthly';
    await expect(block.locator('code')).toHaveText(statement);
    await expect(block.locator('code span[style]').first()).toBeVisible();
    await block.getByRole('button', { name: 'Copy SQL' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-clipboard', statement);
    await expect(block.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(snapshotRequests).toBeGreaterThan(0);
    const loadedRequests = snapshotRequests;
    await sql.getByRole('button', { name: /Query data/ }).click();
    await sql.getByRole('button', { name: /Query data/ }).click();
    await expect(sql.getByRole('cell', { name: 'January', exact: true })).toBeVisible();
    expect(snapshotRequests).toBe(loadedRequests);
    await expect(process.locator('article')).toHaveCount(0);
});

test('datasource Data Agent uses shared references, folders and one-turn Report mode', async ({ page }, testInfo) => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const folder = await mkdtemp(join(tmpdir(), 'dory-chat-folder-'));
    try {
        await mkdir(join(folder, 'notes'));
        await writeFile(join(folder, 'notes', 'context.md'), '# Definitions\nRevenue means paid orders.');
        await openAnalysis(page);
        await page.route('**/api/work-documents?*', route =>
            route.fulfill({ json: { documents: [{ id: 'ref-report', title: 'Quarterly report', revision: 2, status: 'ready', chatId: 'elsewhere' }] } }),
        );
        await page.route('**/api/actions/execute', route => {
            const { actionId } = route.request().postDataJSON();
            if (actionId === 'artifact.list') return route.fulfill({ json: { ok: true, data: { rows: [], total: 0 } } });
            return route.fallback();
        });
        let submission: { outputIntent?: string; references?: Array<{ id?: string }>; messages: Array<{ parts: Array<{ type: string; filename?: string }> }> } | undefined;
        await page.route('**/api/chat', route => {
            submission = route.request().postDataJSON();
            return route.fulfill({ status: 400, body: 'Simulated model failure: draft preserved' });
        });
        const composer = page.getByTestId('agent-composer');
        await composer.getByRole('textbox').fill('@report');
        await page.getByRole('option', { name: /Quarterly report/ }).click();
        await composer.getByRole('button', { name: 'Add', exact: true }).click();
        const picker = page.waitForEvent('filechooser');
        await page.getByRole('menuitem', { name: 'Add folder', exact: true }).click();
        await (await picker).setFiles(folder);
        await expect(composer.getByText(/notes\/context.md/)).toBeVisible();
        await composer.getByRole('button', { name: 'Add', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Report · generate and save' }).click();
        // Replacing the contenteditable value would remove the selected reference chip.
        await composer.getByRole('textbox').focus();
        await page.keyboard.press('End');
        await page.keyboard.insertText('Create a new report using these definitions.');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => submission?.outputIntent).toBe('report');
        expect(submission?.references?.[0].id).toBe('ref-report');
        expect(submission?.messages.at(-1)?.parts.find(part => part.type === 'file')?.filename).toMatch(/notes\/context.md$/);
        await expect(page.getByText('Simulated model failure: draft preserved')).toBeVisible();
        await expect(composer.getByRole('textbox')).toContainText('Create a new report using these definitions.');
        await expect(composer.getByText(/notes\/context.md/)).toBeVisible();
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('datasource-composer.png') });
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test('the datasource welcome screen carries attachments into its first turn and restores failed drafts', async ({ page }) => {
    await openAnalysis(page);
    let created = false;
    const freshSession = { ...session, id: 'new-attachment-chat' };
    await page.route('**/api/chat/sessions*', route => {
        if (route.request().method() === 'POST') {
            created = true;
            return route.fulfill({ json: { code: 0, data: { session: freshSession } } });
        }
        return route.fulfill({ json: { code: 0, data: { sessions: created ? [freshSession] : [] } } });
    });
    await page.route('**/api/chat/session/new-attachment-chat', route => route.fulfill({ json: { code: 0, data: { session: freshSession, messages: [] } } }));
    await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
    let requests = 0;
    await page.route('**/api/chat', route => {
        requests += 1;
        const body = route.request().postDataJSON();
        expect(body.messages.at(-1).parts.find((part: { type: string }) => part.type === 'file').filename).toBe('first.md');
        return route.fulfill({ status: 400, body: 'Attachment model unavailable' });
    });
    await page.reload();
    const composer = page.getByTestId('agent-composer');
    await expect(page.getByRole('heading', { name: 'Ask anything about your data' })).toBeVisible();
    await composer
        .locator('input[type=file]')
        .first()
        .setInputFiles({ name: 'first.md', mimeType: 'text/markdown', buffer: Buffer.from('# My first attachment') });
    // An attachment alone is sufficient to send; no input text is required.
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await expect(page.getByText('Attachment model unavailable')).toBeVisible();
    await expect(composer.getByText('first.md', { exact: true })).toBeVisible();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => requests).toBe(2);
    await expect(composer.getByText('first.md', { exact: true })).toBeVisible();
});

async function openSqlCopilot(page: Page, availability: 'ready' | 'missing' | Promise<'ready'> = 'ready', messages: unknown[] = []) {
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    await page.route('**/api/ai/availability?purpose=default', async route => route.fulfill({ json: { status: await availability, canManage: true } }));
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId === 'tab.list')
            return route.fulfill({
                json: {
                    ok: true,
                    data: [
                        {
                            tabId: 'copilot-editor',
                            userId: 'test-user',
                            connectionId: connection.connection.id,
                            tabType: 'sql',
                            tabName: 'Copilot verification',
                            content: 'select 1;',
                            orderIndex: 0,
                        },
                    ],
                },
            });
        if (actionId === 'tab.save') return route.fulfill({ json: { ok: true, data: input.state } });
        return route.fallback();
    });
    await page.route('**/api/chat/session/copilot*', route => route.fulfill({ json: { code: 0, data: { session: { ...session, id: 'copilot-chat', type: 'copilot' } } } }));
    await page.route('**/api/chat/session/copilot-chat', route =>
        route.fulfill({ json: { code: 0, data: { session: { ...session, id: 'copilot-chat', type: 'copilot' }, messages } } }),
    );
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    const sessionLoaded = page.waitForResponse(response => response.url().includes('/api/chat/session/copilot-chat'));
    await page.goto(`/${organization}/${connection.connection.id}/sql-console`);
    await expect(page.getByRole('tab', { name: /Copilot verification/ })).toBeVisible();
    if (!(await page.getByRole('tab', { name: 'Ask', exact: true }).isVisible())) await page.getByRole('button', { name: 'Toggle Work', exact: true }).click();
    await page.getByRole('tab', { name: 'Ask', exact: true }).click();
    const input = page.getByPlaceholder('Ask about this SQL / let AI fix or rewrite it, Shift + Enter for a new line');
    await expect(input).toBeVisible();
    await expect(page.getByTestId('agent-composer')).toHaveCount(0);
    await sessionLoaded;
    return input;
}

test('SQL Copilot shares the compact schema and query trace with the datasource chat', async ({ page }) => {
    const sql = 'SELECT COUNT(*) AS orders FROM orders';
    await openSqlCopilot(page, 'ready', [
        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'How many orders do we have?' }] },
        {
            id: 'reply',
            role: 'assistant',
            metadata: { analysisDurationMs: 5300 },
            parts: [
                { type: 'tool-exploreSchema', toolCallId: 'schema', state: 'output-available', input: {}, output: { tables: ['orders'] } },
                {
                    type: 'tool-sqlRunner',
                    toolCallId: 'sql',
                    state: 'output-available',
                    input: { sql },
                    output: { type: 'sql-result', ok: true, sql, database: 'main', rowCount: 1, columns: [{ name: 'orders', type: 'number' }], previewRows: [{ orders: 42 }] },
                },
                { type: 'text', text: 'There are 42 orders.' },
            ],
        },
    ]);
    const process = page.getByTestId('chat-analysis-process');
    const toggle = process.getByRole('button', { name: 'Worked for 5s' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(process.locator('[data-tool-name="exploreSchema"]')).toBeVisible();
    const query = process.locator('[data-tool-name="sqlRunner"]');
    await query.getByRole('button', { name: /Query data/ }).click();
    await expect(query.getByTestId('trace-sql').locator('code')).toHaveText(sql);
    await expect(query.getByRole('cell', { name: '42', exact: true })).toBeVisible();
    await expect(query.getByRole('button', { name: 'Replace SQL', exact: true })).toBeVisible();
    await expect(query.getByRole('button', { name: 'New Tab', exact: true })).toBeVisible();
    await toggle.click();
    await expect(page.getByText('There are 42 orders.', { exact: true })).toBeVisible();
    await expect(query).not.toBeVisible();
});

test('failed SQL tool parts explain a missing database without exposing raw diagnostics', async ({ page }) => {
    const sql = 'SELECT id FROM REVINFO';
    await openSqlCopilot(page, 'ready', [
        { id: 'q', role: 'user', parts: [{ type: 'text', text: sql }] },
        {
            id: 'a',
            role: 'assistant',
            metadata: { analysisDurationMs: 2700 },
            parts: [
                {
                    type: 'tool-sqlRunner',
                    toolCallId: 'db',
                    state: 'output-error',
                    input: { sql },
                    errorText: 'Choose an explicit database from the selected databases, list_databases or the connection default before querying.',
                },
                { type: 'text', text: 'The query did not run.' },
            ],
        },
    ]);
    const process = page.getByTestId('chat-analysis-process');
    await process.getByRole('button', { name: /Worked for/ }).click();
    await process.getByRole('button', { name: /Query data/ }).click();
    await expect(process.getByTestId('trace-sql')).toContainText(sql);
    await expect(process).toContainText('No database was selected for the query.');
    await expect(process).not.toContainText('Unknown error');
    await expect(process.getByText(/list_databases/)).not.toBeVisible();
});

test('SQL Copilot submits once when Enter is repeated during the AI check', async ({ page }) => {
    let allow!: (status: 'ready') => void;
    const check = new Promise<'ready'>(resolve => (allow = resolve));
    const input = await openSqlCopilot(page, check);
    const requests: string[] = [];
    await page.route('**/api/chat', route => {
        requests.push(route.request().postDataJSON().messages.at(-1).parts[0].text);
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await input.fill('Only one turn');
    const checking = page.waitForRequest('**/api/ai/availability?purpose=default');
    await input.press('Enter');
    await checking;
    await input.press('Enter');
    expect(requests).toEqual([]);
    allow('ready');
    await expect(input).toHaveValue('');
    expect(requests).toEqual(['Only one turn']);
});

test('SQL Copilot retains its original input and sends the editor context', async ({ page }) => {
    const input = await openSqlCopilot(page);
    let submitted: { copilotEnvelope?: unknown; analysisScope?: unknown } | undefined;
    await page.route('**/api/chat', route => {
        submitted = route.request().postDataJSON();
        return route.fulfill({ status: 400, body: 'Copilot model unavailable' });
    });
    await input.fill('Explain this SQL');
    await input.press('Enter');
    await expect.poll(() => submitted?.copilotEnvelope).toBeTruthy();
    expect(submitted?.analysisScope).toBeUndefined();
    await expect(page.getByText('Copilot model unavailable')).toBeVisible();
    await expect(input).toHaveValue('Explain this SQL');
    await expect(page.getByTestId('ai-setup-notice')).toHaveCount(0);
});

test('SQL Copilot treats a failed availability check as unknown and keeps provider errors readable', async ({ page }) => {
    const input = await openSqlCopilot(page);
    await page.route('**/api/ai/availability?purpose=default', route => route.fulfill({ status: 503, json: { error: 'Service unavailable' } }));
    const message = 'Request failed ' + 'x'.repeat(120);
    await page.route('**/api/chat', route => route.fulfill({ status: 502, json: { error: { code: 'PROVIDER_FAILURE', message } } }));
    await input.fill('Explain this SQL');
    await input.press('Enter');
    const detail = page.getByText(message, { exact: true });
    await expect(detail).toBeVisible();
    expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(page.getByTestId('ai-setup-notice')).toHaveCount(0);
    await expect(page.getByText(/PROVIDER_FAILURE|WORK_MODEL_UNAVAILABLE/)).toHaveCount(0);
    await expect(input).toHaveValue('Explain this SQL');
});

test('SQL Copilot opens AI settings without sending or losing an unconfigured prompt', async ({ page }) => {
    const input = await openSqlCopilot(page, 'missing');
    let posts = 0;
    await page.route('**/api/chat', route => {
        posts++;
        return route.fulfill({ status: 409, json: { error: 'WORK_MODEL_UNAVAILABLE' } });
    });
    await input.fill('Explain this SQL');
    await input.press('Enter');
    const notice = page.getByTestId('ai-setup-notice');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('Set up an AI model');
    await expect(input).toHaveValue('Explain this SQL');
    expect(posts).toBe(0);
    await notice.getByText('Go to settings').click();
    await expect(page).toHaveURL(/\/settings\/ai(?:\?|$)/);
    await page.goBack();
    await expect(input).toHaveValue('Explain this SQL');
    expect(posts).toBe(0);
});

test('SQL inline Ask keeps the prompt and checks availability before generating SQL', async ({ page }) => {
    await openSqlCopilot(page, 'missing');
    let generated = false;
    await page.route('**/api/copilot/action/inline-ask', route => {
        generated = true;
        return route.fulfill({ json: { sql: 'select 2' } });
    });
    await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
    const prompt = page.getByPlaceholder('Describe what you want...');
    await prompt.fill('Count rows in my table');
    await prompt.press('Enter');
    const notice = page.getByTestId('ai-setup-notice');
    await expect(notice.getByRole('link', { name: 'Go to settings' })).toHaveAttribute('href', /\/settings\/ai$/);
    await expect(prompt).toHaveValue('Count rows in my table');
    await expect(prompt).toBeEnabled();
    expect(generated).toBe(false);
});

test('SQL Copilot handles a rejected model without exposing JSON or duplicating the retry', async ({ page }, testInfo) => {
    const input = await openSqlCopilot(page);
    const turns: number[] = [];
    await page.route('**/api/chat', route => {
        turns.push(route.request().postDataJSON().messages.length);
        if (turns.length === 1) return route.fulfill({ status: 409, json: { error: 'WORK_MODEL_UNAVAILABLE' } });
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await input.fill('hello');
    await input.press('Enter');
    const notice = page.getByTestId('ai-setup-notice');
    await expect(notice).toHaveCount(1);
    await expect(page.getByText(/WORK_MODEL_UNAVAILABLE|Response error|Work did not return usable content/)).toHaveCount(0);
    expect(await notice.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await notice.screenshot({ animations: 'disabled', path: testInfo.outputPath('ai-setup-notice.png') });
    await expect(input).toHaveValue('hello');
    await page.route('**/api/organization/ai-providers', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    providers: [],
                    canManage: true,
                    organizationProviderCapability: { enabled: true },
                    providerResolution: { managementMode: 'organization_editable' },
                    runtime: 'web',
                },
            },
        }),
    );
    await notice.getByText('Go to settings').click();
    await page.getByRole('button', { name: 'Add custom AI' }).click();
    await page.locator('input[type="password"]').fill('fixture-key');
    const checked = page.waitForResponse(response => response.url().endsWith('/api/ai/availability?purpose=default'));
    await page
        .getByRole('dialog')
        .filter({ has: page.locator('input[type="password"]') })
        .last()
        .getByRole('button', { name: 'Add custom AI' })
        .click();
    await checked;
    await page.goBack();
    await expect(notice).toHaveCount(0);
    await expect(input).toHaveValue('hello');
    expect(turns).toEqual([1]);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(notice).toHaveCount(0);
    expect(turns).toEqual([1, 1]);
});

test('a failed conclusion save keeps the later reply visible without repeating the draft answer', async ({ page }, testInfo) => {
    await openAnalysis(page, true, false, { replyAfterFailure: true });
    const reply = 'The query result is available, but saving the conclusion failed. Please retry in a new turn.';
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(page.getByText(answer, { exact: true })).toHaveCount(0);
    await page.getByTestId('chat-analysis-process').locator(':scope > button').click();
    await expect(page.locator('[data-tool-name="finishAnalysis"]')).toHaveCount(1);
    await page.getByText(reply, { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('failed-save-with-answer.png') });
    await page.reload();
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(page.getByText(answer, { exact: true })).toHaveCount(0);
});

test('legacy SDK charts stay with the answer when activity collapses and after refresh', async ({ page }, testInfo) => {
    await openAnalysis(page, false, false, { interleaved: true });
    const process = page.getByTestId('chat-analysis-process');
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await process.locator(':scope > button').click();
    const response = page.getByTestId('chat-response-timeline');
    const intro = response.getByText('I will read the business definition before analyzing the results.', { exact: true });
    const update = response.getByText('The definition is confirmed. I will query the data next.', { exact: true });
    await expect(update).toBeVisible();
    const order = await response.evaluate(element => {
        const children = [...element.querySelectorAll('[data-testid="chat-tool-group"], p')];
        return children.map(node => node.textContent ?? '');
    });
    expect(order.findIndex(text => text.includes('I will read'))).toBeLessThan(order.findIndex(text => text.includes('Read Knowledge source')));
    expect(order.findIndex(text => text.includes('Read Knowledge source'))).toBeLessThan(order.findIndex(text => text.includes('The definition is confirmed')));
    expect(order.findIndex(text => text.includes('The definition is confirmed'))).toBeLessThan(order.findIndex(text => text.includes('Query data')));
    await expect(intro).toBeVisible();
    await expect(process.getByText(answer, { exact: true })).toHaveCount(0);
    const chart = response.locator('.recharts-wrapper');
    await expect(chart).toBeVisible();
    const chartNode = await chart.elementHandle();
    const visibleOrder = () =>
        response
            .locator('p, .recharts-wrapper')
            .evaluateAll(nodes => nodes.filter(node => !node.closest('[hidden]')).map(node => (node.matches('.recharts-wrapper') ? 'chart' : (node.textContent ?? ''))));
    await process.locator(':scope > button').click();
    await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(chart).toBeVisible();
    expect(await chartNode!.evaluate(node => node.isConnected)).toBe(true);
    const collapsedOrder = await visibleOrder();
    expect(collapsedOrder.findIndex(text => text.includes('The definition is confirmed'))).toBeLessThan(collapsedOrder.indexOf('chart'));
    expect(collapsedOrder.findIndex(text => text.includes(answer))).toBeLessThan(collapsedOrder.indexOf('chart'));
    await page.screenshot({ path: testInfo.outputPath('ordered-sdk-process.png'), fullPage: true });
    await page.reload();
    await expect(page.getByTestId('chat-analysis-process').locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect(chart).toBeVisible();
    expect(await visibleOrder()).toEqual(collapsedOrder);
});

for (const outcome of ['completed', 'failed', 'aborted'] as const) {
    test(`local progress stays chronological and ${outcome} preserves the correct disclosure state`, async ({ page }, testInfo) => {
        await openAnalysis(page, false, false, { serverOnly: true });
        let finished = false;
        let polls = 0;
        const progress = [
            { id: 'intro', sequence: 0, revision: 1, kind: 'text', phase: 'commentary', text: '先读取已有查询结果。' },
            { id: 'read', sequence: 1, revision: 1, kind: 'tool', toolName: 'dory_artifacts', state: 'completed', eventId: 'read-event' },
            { id: 'update', sequence: 2, revision: 1, kind: 'text', phase: 'commentary', text: '结果有 42 条记录，继续检查报告。' },
            { id: 'report', sequence: 3, revision: 1, kind: 'tool', toolName: 'createWorkReport', state: 'running', eventId: 'report-event' },
        ];
        await page.route('**/api/chat/run-activity*', route => {
            polls++;
            return route.fulfill({
                json: {
                    work: {
                        workId: 'run-1',
                        status: finished ? (outcome === 'completed' ? 'completed' : 'error') : 'active',
                        metadata: {
                            chatTurn: {
                                requestId: 'turn-1',
                                outcome: finished ? outcome : undefined,
                                startedAt: '2026-10-26T00:00:00.000Z',
                                finishedAt: finished ? '2026-10-26T00:01:21.000Z' : undefined,
                            },
                        },
                    },
                    progress: finished
                        ? [
                              ...progress.slice(0, -1),
                              { ...progress.at(-1), state: outcome === 'completed' ? 'completed' : 'failed' },
                              { id: 'final', sequence: 4, revision: 1, kind: 'text', phase: 'final', text: '已保留分析结果。' },
                          ]
                        : progress,
                    events: [{ eventId: 'read-event', toolName: 'dory_artifacts', status: 'success', inputSummary: { requestId: 'turn-1' } }],
                    runHref: '/agent-runs/run-1',
                    workspaceHref: null,
                },
            });
        });
        // Exercise the global Work entry using the same shared renderer.
        await page.route('**/api/data-agent', route => route.fulfill({ json: { sessions: [session], connections: [connection.connection], models: [] } }));
        const organization = new URL(page.url()).pathname.split('/')[1];
        await page.goto(`/${organization}/work?chat=analysis-chat`);
        const process = page.getByTestId('chat-analysis-process');
        await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'true');
        await expect(process.getByText('先读取已有查询结果。', { exact: true })).toBeVisible();
        await expect(process.getByText('结果有 42 条记录，继续检查报告。', { exact: true })).toBeVisible();
        await expect(process.locator('[data-tool-name="readArtifact"]')).toHaveCount(1);
        await expect(process.getByTestId('chat-unplaced-activity')).toHaveCount(0);
        await process.locator(':scope > button').click();
        const previous = polls;
        await expect.poll(() => polls).toBeGreaterThan(previous);
        await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
        await process.locator(':scope > button').click();
        finished = true;
        await expect(page.getByText('已保留分析结果。', { exact: true })).toBeVisible();
        // Keep the user's decision to inspect the trace across the final poll.
        await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'true');
        await expect(process.locator(':scope > button')).toHaveText('Worked for 1m 21s');
        await expect(page.getByRole('button', { name: /^(Generate report|生成报告)$/i })).toHaveCount(0);
        await expect(process.getByRole('button', { name: /Read query result|读取查询结果/ })).toBeVisible();
        await expect(page.getByText(answer, { exact: true })).toHaveCount(0);
        if (outcome === 'completed') {
            await process.locator(':scope > button').click();
            await page.evaluate(() => localStorage.setItem('theme', 'dark'));
            await page.reload();
            await page.setViewportSize({ width: 390, height: 844 });
            await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
            await process.locator(':scope > button').click();
            await expect(page.getByText('已保留分析结果。', { exact: true })).toHaveCount(1);
            await page.screenshot({ path: testInfo.outputPath('ordered-local-dark-narrow.png'), fullPage: true });
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        } else {
            await page.reload();
            await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
            await expect(page.getByText('已保留分析结果。', { exact: true })).toHaveCount(1);
        }
    });
}

for (const version of ['legacy', 'current'] as const) {
    test(`report save failure retains the answer without an empty response warning (${version})`, async ({ page }) => {
        await openAnalysis(page, false, false, { serverOnly: true, reportFailure: version });
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
        await expect(page.getByTestId('report-save-error')).toBeVisible();
        await expect(page.getByText(/Report not saved|报告未保存/, { exact: true })).toBeVisible();
        await expect(page.getByText(/has not returned usable content|暂未返回可用内容/)).toHaveCount(0);
        await page.reload();
        await expect(page.getByTestId('report-save-error')).toBeVisible();
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
        const organization = new URL(page.url()).pathname.split('/')[1];
        await page.route('**/api/data-agent', route => route.fulfill({ json: { sessions: [session], connections: [connection.connection], models: [] } }));
        await page.goto(`/${organization}/work?chat=analysis-chat`);
        await expect(page.getByTestId('report-save-error')).toBeVisible();
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
    });
}

test('Copilot resumes in the editor, cancel sends nothing and a legacy database choice starts exactly once', async ({ page }) => {
    await openSqlCopilot(page, 'ready', [
        { id: 'q', role: 'user', parts: [{ type: 'text', text: 'Count orders' }] },
        {
            id: 'partial',
            role: 'assistant',
            parts: [{ type: 'text', text: 'Analysis incomplete' }],
            metadata: { userMessageId: 'q', completion: { status: 'partial', canContinue: true, completed: [], unfinished: ['RESPONSE_TRUNCATED'] } },
        },
    ]);
    const calls: Array<{ tabId: string; chatId: string; resumeMessageId: string; copilotEnvelope: { meta: { tabId: string } }; messages: unknown[]; restartDatabase?: unknown }> =
        [];
    await page.route('**/api/chat', route => {
        const body = route.request().postDataJSON();
        calls.push(body);
        if (!body.restartDatabase)
            return route.fulfill({
                status: 409,
                json: { error: 'CHAT_DATABASE_REQUIRED', choices: [{ name: 'MySQL', connectionId: connection.connection.id, databases: ['sales', 'production'] }] },
            });
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    const card = page.getByTestId('chat-completion');
    await card.getByRole('button', { name: 'View unfinished steps' }).click();
    await expect(card).toContainText('The model reached its output limit.');
    const retry = card.getByRole('button', { name: 'Continue unfinished steps' });
    await retry.click();
    const dialog = page.getByRole('dialog', { name: 'Choose a database' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Start new analysis' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();
    expect(calls).toHaveLength(1);
    await retry.click();
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: 'MySQL / sales' }).click();
    await dialog.getByRole('button', { name: 'Start new analysis' }).click();
    await expect.poll(() => calls.length).toBe(3);
    for (const call of calls) {
        expect(call.tabId).toBe('copilot-editor');
        expect(call.copilotEnvelope.meta.tabId).toBe(call.tabId);
        expect(call.chatId).toBe('copilot-chat');
        expect(call.resumeMessageId).toBe('partial');
        expect(call.messages).toHaveLength(1);
    }
    expect(calls[2].messages[0]).toMatchObject({ role: 'user', parts: [{ type: 'text', text: 'Count orders' }] });
    expect(calls[2]).toMatchObject({ database: 'sales', mode: 'copilot' });
    expect(calls[2].restartDatabase).toEqual({ connectionId: connection.connection.id, database: 'sales' });
});

test('switching sessions hides the previous history immediately and only submits the active question', async ({ page }) => {
    await openAnalysis(page);
    const next = { ...session, id: 'chat-b', title: 'Second analysis' };
    const loaded = Promise.withResolvers<void>();
    await page.route('**/api/chat/sessions*', route => route.fulfill({ json: { code: 0, data: { sessions: [session, next] } } }));
    await page.route('**/api/chat/session/chat-b', async route => {
        await loaded.promise;
        await route.fulfill({ json: { code: 0, data: { session: next, messages: [{ id: 'history-b', role: 'user', parts: [{ type: 'text', text: 'Original B question' }] }] } } });
    });
    await page.reload();
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toBeVisible();
    await page.getByText('Second analysis', { exact: true }).click();
    await expect(page.getByRole('link', { name: 'View Agent Run' })).toHaveCount(0);
    const composer = page.getByTestId('agent-composer');
    await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    loaded.resolve();
    await expect(page.getByText('Original B question', { exact: true })).toBeVisible();
    const calls: Array<{ chatId: string; messages: Array<{ parts: Array<{ text: string }> }> }> = [];
    await page.route('**/api/chat', route => {
        calls.push(route.request().postDataJSON());
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await composer.getByRole('textbox').fill('Question for B');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0].chatId).toBe(next.id);
    expect(calls[0].messages).toHaveLength(1);
    expect(calls[0].messages[0].parts[0].text).toBe('Question for B');
});

test('SQL Copilot Ask receives a private rule once and leaves it out of subsequent chat history', async ({ page }) => {
    const input = await openSqlCopilot(page);
    const {
        data: { access },
    } = await (await page.request.get('/api/organization/access')).json();
    const connectionId = connection.connection.id;
    const written: unknown[] = [];
    const requests: string[] = [];
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId === 'knowledge.readMemory') return route.fulfill({ json: { ok: true, data: null } });
        if (actionId === 'knowledge.saveMemory') {
            written.push(input);
            return route.fulfill({ json: { ok: true, data: { ...input, revision: 1 } } });
        }
        return route.fallback();
    });
    await page.route('**/api/chat', route => {
        requests.push(route.request().postData()!);
        const messageId = 'reply-' + requests.length;
        const chunks = [
            { type: 'start', messageId },
            { type: 'text-start', id: 'text' },
            { type: 'text-delta', id: 'text', delta: 'I will use that rule.' },
            { type: 'text-end', id: 'text' },
            { type: 'finish', finishReason: 'stop' },
            ...(requests.length === 1
                ? [
                      {
                          type: 'data-memory',
                          transient: true,
                          data: {
                              userId: access.userId,
                              organizationId: access.organizationId,
                              messageId,
                              connectionId,
                              suggestion: { key: 'private-fingerprint', connectionId, text: 'Revenue must deduct refunds', revision: null },
                          },
                      },
                  ]
                : []),
        ];
        return route.fulfill({ contentType: 'text/event-stream', body: chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n' });
    });
    await input.fill('Revenue must deduct refunds');
    await input.press('Enter');
    const hint = page.getByTestId('memory-suggestion');
    await expect(hint).toContainText('Revenue must deduct refunds');
    expect(written).toHaveLength(0);
    await hint.getByRole('button', { name: 'Remember', exact: true }).click();
    await expect(hint).toHaveCount(0);
    expect(written).toEqual([expect.objectContaining({ connectionId, contentText: 'Revenue must deduct refunds', origin: 'suggestion' })]);
    await input.fill('Explain the total');
    await input.press('Enter');
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).not.toContain('private-fingerprint');
    await expect(hint).toHaveCount(0);
});
