import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';
import type { SqlHandoffPreview, SqlHandoffHistoryEntry } from '@dory/shared/types/sql-handoff';
import type { ReportUpdateItem } from '@dory/shared/types/report-updates';

test('Report uses the linked data source, hands failed SQL to AI, and updates across tabs', async ({ page }) => {
    await exerciseReport(page, 'update');
});

test('Report hands a verified revision to its original conversation and restores the sent SQL after a lost response', async ({ page }) => {
    await exerciseReport(page, 'handoff');
});

async function exerciseReport(page: Page, mode: 'update' | 'handoff') {
    test.setTimeout(180000);
    const connection = createWorkbenchConnection({ id: 'report-finance' }),
        unrelated = createWorkbenchConnection(),
        connectionId = connection.connection.id,
        workId = 'baidu-report-test',
        documentId = 'baidu-test';
    const sourceDatabase = 'china_data';
    const sourceSchema = 'reporting';
    const failedSql = 'SELECT year FROM missing_financials';
    const queryError = 'Catalog Error: missing_financials was not found';
    const originalSql = 'SELECT year, amount FROM financials';
    const tab = { tabId: 'baidu-metrics', tabType: 'sql', tabName: '核心财务指标', content: originalSql, connectionId, userId: 'fixture', workId };
    const tabs = new Map([[tab.tabId, tab]]);
    const sessions = new Map<string, any>();
    const originalRows = [
        { year: 2023, amount: 366.15 },
        { year: 2024, amount: 212.34 },
        { year: 2025, amount: -30.13 },
    ];
    const originalColumns = [
        { name: 'year', type: 'INTEGER' },
        { name: 'amount', type: 'DECIMAL' },
    ];
    sessions.set('original', {
        session: { sessionId: 'original', tabId: tab.tabId, connectionId, status: 'success', sqlText: originalSql, resultSetCount: 1 },
        queryResultSets: [
            {
                sessionId: 'original',
                setIndex: 0,
                resultSetId: 'old-set',
                title: 'Historical financial metrics',
                sqlText: originalSql,
                rowCount: originalRows.length,
                columns: [],
                status: 'success',
                dataAvailability: 'full',
            },
        ],
        results: [originalRows],
    });
    const chartReads: string[] = [];
    const content = {
        sourceWorkId: workId,
        body: '## 财务概览\n\n<DataTable source="metrics" />\n\n## 现金流分析\n\n现金流分析正文。',
        format: 'restricted-mdx',
        visuals: [{ id: 'metrics', title: '核心财务指标', type: 'table', evidenceId: 'old' }],
        evidence: [{ artifactId: 'old', title: '核心财务指标', sql: originalSql, sourceSchemaName: sourceSchema, columns: ['year', 'amount'], rows: [] }],
        knowledge: [],
    };
    let items: ReportUpdateItem[] = [],
        draftRevision = 1,
        version = 1,
        commits = 0;
    let preview: SqlHandoffPreview | undefined;
    let submissions = 0;
    const turns: { id: string; metadata?: { sqlHandoffId?: string } }[] = [];
    const session = { id: 'original-chat', type: 'global', title: 'Original question', connectionId: null, scope: { connectionIds: [connectionId] } };
    await mockWorkbenchApis(page, { initialConnections: [unrelated, connection] });
    if (mode === 'handoff') {
        await page.route('**/api/chat/work-writes', route => route.fulfill({ json: { saved: true, mode: 'read', writable: false, batches: [], actions: [] } }));
        await page.route('**/api/ai/availability?purpose=work', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
        await page.route('**/api/data-agent', route =>
            route.fulfill({ json: { connections: [{ id: connectionId, name: 'Finance', type: 'postgres' }], models: [], sessions: [session] } }),
        );
        await page.route('**/api/chat/session/original-chat', route =>
            route.fulfill({ json: { code: 0, data: { session, messages: [{ id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Initial result' }] }, ...turns] } } }),
        );
        await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
        await page.route('**/api/chat', route => {
            submissions++;
            const turn = route.request().postDataJSON().messages.at(-1);
            expect(turn.metadata.sqlHandoffId).toBe(preview?.handoffId);
            turns.push(turn);
            return route.abort();
        });
    }
    await page.route('**/api/works/' + workId + '/events', route => route.fulfill({ json: { code: 0 } }));
    await page.route('**/api/works/' + workId + '/snapshot', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    snapshot: {
                        work: { workId, title: '百度最近 3 年财报怎么样', connectionId },
                        tabs: [...tabs.values()],
                        sessions: [{ ...sessions.get('original'), results: [[]] }],
                    },
                },
            },
        }),
    );
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON(),
            reply = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        switch (actionId) {
            case 'work.prepareSqlHandoff': {
                expect(input.source).toBe('report');
                expect(input.workId).toBe(workId);
                expect(input.report).toMatchObject({ documentId, revision: 1 });
                expect(items).toHaveLength(1);
                const [result] = items[0].results;
                expect(input.items).toEqual([{ sourceArtifactId: 'old', result, executedSql: originalSql + ' ORDER BY year' }]);
                preview = {
                    handoffId: 'handoff-sql',
                    chatId: session.id,
                    chatTitle: session.title,
                    projectId: null,
                    evidence: {
                        source: 'report',
                        workId,
                        report: input.report,
                        items: [
                            {
                                original: { ...result, sql: originalSql, resultSetId: 'old-set', sessionId: 'original' },
                                sourceArtifactId: 'old',
                                title: tab.tabName,
                                result,
                                artifactId: 'new',
                                executedAt: new Date().toISOString(),
                                columns: ['year', 'amount'],
                            },
                        ],
                    },
                };
                return reply(preview);
            }
            case 'work.getSqlHandoff':
                expect(input).toEqual({ chatId: session.id, handoffId: preview?.handoffId });
                return reply(preview);
            case 'work.listSqlHandoffHistory': {
                if (!preview) throw new Error('Expected prepared report handoff');
                const { title, sourceArtifactId, artifactId, result, original } = preview.evidence.items[0];
                expect(input).toEqual({ chatId: session.id, messageIds: [turns[0].id] });
                return reply([
                    {
                        messageId: turns[0].id,
                        available: true,
                        handoffId: preview.handoffId,
                        source: 'report',
                        items: [
                            {
                                title,
                                sourceArtifactId,
                                artifactId,
                                resultSetId: result.resultSetId,
                                setIndex: result.setIndex,
                                rowCount: result.rowCount,
                                originalSql: original.sql,
                                revisedSql: result.sql,
                                resultAvailable: true,
                            },
                        ],
                    },
                ] satisfies SqlHandoffHistoryEntry[]);
            }
            case 'report.updates.get':
                return reply({
                    document: { id: documentId, title: '百度最近 3 年财报怎么样', content, revision: input.revision },
                    latestRevision: version,
                    userId: 'fixture',
                    baseRevision: version,
                    draftRevision,
                    items,
                    bindings: {
                        old: {
                            tabId: tab.tabId,
                            sessionId: 'original',
                            setIndex: 0,
                            sql: originalSql,
                            connectionId,
                            database: sourceDatabase,
                            resultSetId: 'old-set',
                            rowCount: originalRows.length,
                        },
                    },
                });
            case 'report.updates.save':
                items = input.items;
                return reply({ draftRevision: ++draftRevision });
            case 'report.updates.commit': {
                expect(items).toHaveLength(2);
                expect(items[0].originalSql).toBe(originalSql);
                expect(items[0].results[0].rowCount).toBe(9);
                expect(items[1].originalSql).toBeNull();
                expect(items[1].results.map(result => result.setIndex)).toEqual([0, 1]);
                if (input.mode === 'preview') {
                    return reply({
                        revision: version,
                        draftRevision,
                        previews: [
                            {
                                resultSetId: items[0].results[0].resultSetId,
                                sourceArtifactId: 'old',
                                title: '核心财务指标',
                                rowCount: 9,
                                columns: ['year', 'amount'],
                                added: [],
                                removed: [],
                                ambiguous: false,
                                review: ['现金流分析正文。'],
                                targets: [
                                    { id: 'metrics', title: '总计', occurrences: 1, missing: [], dependencies: [] },
                                    { id: 'trend', title: '趋势', occurrences: 2, missing: [], dependencies: [] },
                                ],
                            },
                        ],
                    });
                }
                expect(input.mode).toBe('apply');
                expect(input.selections[0].visualIds).toEqual(['metrics']);
                expect(input.accepted).toEqual([]);
                commits++;
                items = [items[1]];
                return reply({ revision: version, draftRevision: ++draftRevision });
            }
            case 'connection.list':
                return reply({ connections: [unrelated, connection] });
            case 'connection.get':
                return reply(input.id === connectionId ? connection : unrelated);
            case 'connection.connect':
                return reply({ connectionId, status: 'Connected' });
            case 'schema.listDatabases':
                return reply({
                    databases:
                        input.connectionId === connectionId
                            ? [
                                  { label: 'Other catalog', value: 'other' },
                                  { label: 'China data', value: sourceDatabase },
                              ]
                            : [{ label: 'Unrelated database', value: 'unrelated' }],
                });
            case 'schema.listTables':
                return reply({ tables: input.connectionId === connectionId && input.database === sourceDatabase ? [{ name: 'financials' }] : [] });
            case 'schema.listViews':
                return reply({ views: [] });
            case 'tab.list':
                return reply([...tabs.values()]);
            case 'tab.save':
                tabs.set(input.tabId, input.state);
                return reply(input.state);
            case 'query.resultSets.list':
                return reply({ resultSets: sessions.get(input.sessionId)?.queryResultSets ?? [] });
            case 'resultSet.chart.read': {
                chartReads.push(input.resultSetId);
                expect(['year', 'amount']).toContain(input.xKey);
                expect(input.yKey).toMatch(/^(count|(?:sum|avg|min|max|count_distinct):(year|amount))$/);
                const payload = [...sessions.values()].find(session => session.queryResultSets.some((set: { resultSetId: string }) => set.resultSetId === input.resultSetId));
                const index = payload?.queryResultSets.findIndex((set: { resultSetId: string }) => set.resultSetId === input.resultSetId);
                const rows: typeof originalRows = index === undefined ? [] : payload.results[index];
                return reply({
                    data: rows.map(row => ({ xLabel: String(row.year), value: row.amount })),
                    series: [{ key: 'value', label: 'Amount' }],
                });
            }
            case 'resultSet.rows.read': {
                const payload = [...sessions.values()].find(session => session.queryResultSets.some((set: { resultSetId: string }) => set.resultSetId === input.resultSetId));
                const set = payload?.queryResultSets.find((set: { resultSetId: string }) => set.resultSetId === input.resultSetId);
                const rows = payload?.results[set?.setIndex] ?? [];
                return reply({
                    resultSetId: input.resultSetId,
                    offset: input.offset ?? 0,
                    limit: input.limit,
                    rowCount: rows.length,
                    rows: rows.slice(input.offset ?? 0, (input.offset ?? 0) + (input.limit ?? rows.length)),
                    columns: input.resultSetId === 'old-set' ? originalColumns : (set?.columns ?? []),
                    dataAvailability: 'full',
                });
            }
            case 'query.session.get':
                return reply(sessions.get(input.sessionId)?.session ?? null);
            default:
                return reply({});
        }
    });
    await page.route('**/api/sql-console/query/stream', route => {
        const { input } = route.request().postDataJSON();
        expect(input.connectionId).toBe(connectionId);
        expect(input.database).toBe(sourceDatabase);
        expect(input.schema).toBe(sourceSchema);
        const now = new Date().toISOString();
        const rows = Array.from({ length: 9 }, (_, i) => ({ year: 2023 + Math.floor(i / 3), amount: i + 1 }));
        const failed = input.sql === failedSql;
        const payload = {
            session: {
                sessionId: input.sessionId,
                tabId: input.tabId,
                connectionId,
                database: sourceDatabase,
                sqlText: input.sql,
                status: failed ? 'error' : 'success',
                errorMessage: failed ? queryError : null,
                resultSetCount: 1,
                startedAt: now,
                finishedAt: now,
            },
            queryResultSets: [
                {
                    sessionId: input.sessionId,
                    setIndex: 0,
                    resultSetId: 'rs-' + input.sessionId,
                    title: '指标',
                    sqlText: input.sql,
                    sourceDatabaseName: sourceDatabase,
                    rowCount: failed ? 0 : 9,
                    errorMessage: failed ? queryError : null,
                    dataAvailability: failed ? 'none' : 'full',
                    previewRowCount: 9,
                    columns: [
                        { name: 'year', type: 'INTEGER' },
                        { name: 'amount', type: 'INTEGER' },
                    ],
                    status: failed ? 'error' : 'success',
                },
            ],
            results: [failed ? [] : rows],
        };
        if (input.sql.includes('cash_flow')) {
            payload.session.resultSetCount = 2;
            payload.queryResultSets.push({
                ...payload.queryResultSets[0],
                sqlText: 'SELECT year, amount FROM cash_flow',
                title: '现金流',
                setIndex: 1,
                resultSetId: 'cash-' + input.sessionId,
            });
            payload.results.push(rows);
        }
        sessions.set(input.sessionId, payload);
        const preview = {
            ...payload,
            queryResultSets: payload.queryResultSets.map(set => ({ ...set, previewRowCount: failed ? 0 : 2 })),
            results: payload.results.map(result => result.slice(0, 2)),
        };
        return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'session-finished', payload: preview }) + '\n' });
    });
    await page.route('**/api/copilot/action', route =>
        route.fulfill({ json: { title: 'Correct the table name', explanation: 'Use the linked table.', fixedSql: originalSql, risk: 'low' } }),
    );
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    const href = '/' + org + '/reports/' + documentId + '/workspace?revision=1&run=' + workId + '&connection=' + unrelated.connection.id;
    await page.goto(mode === 'update' ? href + '&q=Olist&archiveState=all' : href, { waitUntil: 'domcontentloaded' });
    const panel = page.getByTestId('report-updates');
    await expect(panel.getByRole('heading', { name: 'Report updates' })).toBeVisible();
    await expect(page.getByText('China data', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Insert SELECT for financials' })).toBeVisible();
    await expect(page.getByTestId('run-query')).toBeEnabled();
    async function edit(sql: string) {
        await page.evaluate(value => window.__DORY_E2E_MONACO__!.setValue(value), sql);
    }
    await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__?.getValue())).toBe(originalSql);
    const update = panel.getByRole('button', { name: 'Preview changes' });
    await expect(update).toBeDisabled();
    if (mode === 'handoff') {
        const handoff = panel.getByRole('button', { name: 'Hand off to Agent' });
        await edit(originalSql + ' ORDER BY year');
        await expect(handoff).toBeDisabled();
        await page.getByTestId('run-query').click();
        await expect(handoff).toBeEnabled();
        await expect(panel.getByRole('checkbox')).toBeChecked();
        await panel.getByRole('checkbox').click();
        await expect(handoff).toBeDisabled();
        await panel.getByRole('checkbox').click();
        await handoff.click();
        await expect(page).toHaveURL(/\/work\?chat=original-chat/, { timeout: 45000 });
        const composer = page.getByTestId('agent-composer');
        const attachment = composer.getByTestId('sql-handoff-attachment');
        await expect(attachment).toContainText('Original question');
        await attachment.locator('summary').first().click();
        await expect(attachment).toContainText('ORDER BY year');
        await expect(attachment).toContainText('Result 1 · 9 rows');
        await composer.getByRole('textbox').fill('Sort by year to compare annual figures');
        await attachment.getByRole('button', { name: 'Remove SQL changes' }).click();
        await expect(attachment).toHaveCount(0);
        await expect(composer.getByRole('textbox')).toHaveText('Sort by year to compare annual figures');
        expect(submissions).toBe(0);
        await page.goto('/' + org + '/work?chat=original-chat&handoff=handoff-sql');
        await expect(attachment.getByRole('button', { name: 'Remove SQL changes' })).toBeEnabled();
        await composer.getByRole('textbox').fill('Sort the report by year');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => submissions).toBe(1);
        const history = page.getByTestId('sql-handoff-history');
        const toggle = history.getByRole('button', { name: 'SQL changes (1)' });
        await expect(page.getByText('Sort the report by year', { exact: true }).locator('..').getByTestId('sql-handoff-history')).toHaveCount(1);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await toggle.click();
        await expect(history).toContainText('ORDER BY year');
        // The request failed after the message was bound. Do not offer to send the same correction twice.
        await expect(attachment).toHaveCount(0);
        await expect(composer.getByRole('textbox')).toHaveText('');
        await page.reload();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await toggle.click();
        await expect(history.locator('[data-variant="removed"]')).toHaveText(originalSql);
        await expect(history.locator('[data-variant="added"]')).toHaveText(originalSql + ' ORDER BY year');
        expect(submissions).toBe(1);
        expect(commits).toBe(0);
        return;
    }
    const results = page.getByTestId('result-table').filter({ visible: true });
    await results.getByRole('tab', { name: 'Charts', exact: true }).click();
    await expect(results.locator('.recharts-wrapper')).toBeVisible();
    expect(chartReads).toContain('old-set');
    await expect(results.getByText('No columns available for charting.')).toHaveCount(0);
    await results.getByRole('tab', { name: 'Table', exact: true }).click();
    await edit(failedSql);
    await page.getByTestId('run-query').click();
    const executedResult = results.getByRole('tab', { name: 'Result 1: 指标', exact: true });
    await expect(executedResult).toBeVisible();
    await executedResult.click();
    const error = page.getByTestId('sql-error-alert');
    await expect(error).toContainText(queryError);
    await expect(update).toBeDisabled();
    const repairRequest = page.waitForRequest(request => request.url().endsWith('/api/copilot/action'), { timeout: 10000 });
    await error.getByRole('button', { name: 'AI Fix' }).click();
    const { intent, input: repairInput } = (await repairRequest).postDataJSON();
    expect(intent).toBe('fix-sql-error');
    expect(repairInput.meta.connectionId).toBe(connectionId);
    expect(repairInput.lastExecution.database).toBe(sourceDatabase);
    expect(repairInput.lastExecution.sql).toBe(failedSql);
    expect(repairInput.lastExecution.error.message).toBe(queryError);
    await page.getByRole('button', { name: 'Report updates' }).click();
    await edit(originalSql + ' ORDER BY year');
    await expect(panel.getByText('Run required')).toBeVisible();
    await expect(panel.locator('[data-slot="code-block-line"][data-variant="removed"]')).toHaveText(originalSql);
    await edit(originalSql);
    await expect(panel.getByText('No SQL changes')).toBeVisible();
    await edit(originalSql + ' ORDER BY year');
    await page.getByTestId('run-query').click();
    await expect(update).toBeEnabled();
    await edit(originalSql + ' ORDER BY year DESC');
    await expect(update).toBeDisabled();
    await page.getByTestId('run-query').click();
    await expect(panel.getByText('Ran · 9 rows')).toBeVisible();
    await results.getByRole('tab', { name: 'Result 1: 指标', exact: true }).click();
    await results.getByRole('tab', { name: 'Charts', exact: true }).click();
    await expect(results.locator('.recharts-wrapper')).toBeVisible();
    expect(chartReads).toContain([...sessions.values()].at(-1)?.queryResultSets[0].resultSetId);
    await results.getByRole('tab', { name: 'Table', exact: true }).click();
    await page.getByRole('button', { name: /Add tab/i }).click();
    await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__?.getValue())).toBe('');
    await expect(panel.locator('section')).toHaveCount(1);
    const batchSql = 'SELECT year FROM financials; SELECT year, amount FROM cash_flow';
    await edit(batchSql);
    await expect(panel.getByText('New · Run required')).toBeVisible();
    await expect(update).toBeEnabled();
    await page.getByTestId('run-query').click();
    await expect(panel.getByText('New · Ran · 18 rows')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add to report' })).toHaveCount(0);
    await panel.locator('section button').first().click();
    await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__?.getValue())).toBe(originalSql + ' ORDER BY year DESC');
    await page.getByRole('button', { name: 'Back to report' }).click();
    await expect(page).toHaveURL('/' + org + '/reports/' + documentId + '?q=Olist&archiveState=all', { timeout: 45000 });
    await expect(panel).toHaveCount(0);
    await page.goto(href);
    await expect(panel.locator('section')).toHaveCount(2);
    await expect(panel.locator('[data-slot="code-block-line"][data-variant="added"]').last()).toHaveText(batchSql);
    await update.click();
    const previewPanel = panel.getByTestId('report-sql-preview');
    const summary = previewPanel.getByRole('checkbox', { name: '总计' });
    const trend = previewPanel.getByRole('checkbox', { name: /趋势/ });
    await expect(summary).toBeChecked();
    await expect(trend).toBeChecked();
    await trend.click();
    await expect(previewPanel.getByRole('button', { name: 'Suggest revisions' })).toBeEnabled();
    const apply = panel.getByRole('button', { name: 'Apply to draft' });
    await summary.click();
    await expect(apply).toBeDisabled();
    await summary.click();
    await apply.click();
    await expect.poll(() => commits).toBe(1);
    await expect(page).toHaveURL(new RegExp('/reports/' + documentId + '$'), { timeout: 45000 });
    expect(version).toBe(1);
    expect(items).toHaveLength(1);
    version = 2;
    await page.goto(href + '&history=1');
    await expect(panel.getByText('You are viewing a previous version.')).toBeVisible();
    await expect(update).toBeDisabled();
    await panel.getByRole('button', { name: 'Switch to the latest version' }).click();
    await expect(page).toHaveURL(/revision=2/);
    await expect(panel.getByText('You are viewing a previous version.')).toHaveCount(0);
}
