import { expect } from '@playwright/test';
import type { SqlHandoffHistoryEntry, SqlHandoffRun } from '@dory/shared/types/sql-handoff';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import { test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

test('Work lets the user select an executed statement and review it before sending a correction', async ({ page }) => {
    test.setTimeout(120000);
    const connection = createWorkbenchConnection();
    const connectionId = connection.connection.id;
    const chatId = 'query-chat',
        workId = 'work-queries',
        sourceMessageId = 'answer';
    const original = { connectionId, tabId: 'tab', sessionId: 'original', setIndex: 0, sql: 'SELECT count(*) AS n FROM prs', rowCount: 1, resultSetId: 'old', database: 'main' };
    const revised = 'SELECT count(distinct author) AS n FROM prs';
    const batch = 'SELECT 1; ' + revised;
    const model = { id: 'engineering', name: 'Engineering metrics', connectionIds: [connectionId] };
    const models = [{ id: 'operations', name: 'Operations', connectionIds: [connectionId] }, model];
    const session = { id: chatId, type: 'global', title: 'PR authors', scope: { connectionIds: [connectionId], knowledgeMode: 'manual', knowledgeModelIds: [model.id] } };
    const result = { ...original, tabId: 'handoff_old', sessionId: 'revised-session', setIndex: 1, sql: revised, resultSetId: 'new' };
    const sourceArtifactId = 'artifact_old';
    const target = { connectionId, database: 'main', schema: null, table: 'prs' };
    const corrected = 'Use COUNT(DISTINCT author) to count distinct values of author.';
    const edited = 'Count each PR author only once per reporting period.';
    let saves = 0;
    let learned = false;
    const candidate: Candidate = {
        id: 'insight-pr',
        target,
        knowledgeModelId: model.id,
        sourceModelId: model.id,
        connectionId,
        kind: 'business',
        scope: 'model',
        impact: 'result',
        status: 'pending',
        muted: false,
        origin: 'sql',
        createdAt: new Date().toISOString(),
        sourceKeys: ['handoff:' + sourceMessageId],
        text: corrected,
        revision: 1,
    };
    let prepared = 0;
    const preview = {
        chatId,
        chatTitle: session.title,
        handoffId: 'revision',
        projectId: null,
        evidence: {
            source: 'work',
            workId,
            sourceMessageId,
            items: [{ original, sourceArtifactId, result, title: 'PR authors', artifactId: 'artifact_new', columns: ['n'], executedAt: new Date().toISOString() }],
        },
    };
    type Turn = { id: string; metadata?: { sqlHandoffId?: string } };
    let sent: { sqlHandoffId?: string; messages?: Turn[] } | undefined;
    const turns: Turn[] = [];
    let attempts = 0;
    let finish!: () => void;
    const response = new Promise<void>(resolve => {
        finish = resolve;
    });
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    await page.route('**/api/data-agent', route =>
        route.fulfill({ json: { connections: [{ id: connectionId, name: 'Github', type: 'clickhouse' }], models, sessions: [session] } }),
    );
    await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/run-activity?*', route => route.fulfill({ json: { work: { workId, title: session.title, status: 'completed' }, events: [] } }));
    await page.route('**/api/chat/session/query-chat', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        {
                            id: sourceMessageId,
                            role: 'assistant',
                            metadata: { agentRunId: workId, requestId: 'request' },
                            parts: [
                                {
                                    type: 'tool-sqlRunner',
                                    toolCallId: 'call',
                                    state: 'output-available',
                                    input: { sql: original.sql, connectionId, database: original.database },
                                    output: {
                                        result: [{ n: 42 }],
                                        columns: [{ name: 'n', type: 'number' }],
                                        rowCount: 1,
                                        executionTimeMs: 8,
                                        sessionId: original.sessionId,
                                        work: { workId },
                                    },
                                },
                                { type: 'text', text: 'Initial PR count.' },
                            ],
                        },
                        ...turns,
                    ],
                },
            },
        }),
    );
    await page.route('**/api/works/work-queries/snapshot', route =>
        route.fulfill({
            json: {
                data: {
                    snapshot: {
                        sessions: [
                            {
                                session: { ...original, status: 'success', sqlText: original.sql },
                                queryResultSets: [{ ...original, sqlText: original.sql, status: 'success', columns: [{ name: 'n', type: 'number' }] }],
                                results: [[{ n: 42 }]],
                            },
                        ],
                    },
                },
            },
        }),
    );
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        const reply = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        if (actionId === 'knowledge.list' && input?.connectionId === connectionId) return reply({ models });
        if (actionId === 'knowledge.listCandidates') return reply(learned && input.sourceKeys?.includes('handoff:' + sourceMessageId) ? [candidate] : []);
        if (actionId === 'knowledge.updateCandidate') {
            expect(input).toEqual({ action: 'edit', id: candidate.id, expectedRevision: 1, text: edited });
            saves++;
            candidate.text = edited;
            candidate.revision++;
            return reply(candidate);
        }
        if (actionId === 'work.runHandoffSql') {
            if (input.sql === revised) {
                learned = true;
                expect(input).toEqual({ workId, chatId, sourceMessageId, sourceArtifactId, sql: revised });
                return reply({
                    sourceMessageId,
                    original,
                    results: [{ pointer: { ...result, setIndex: 0, sessionId: 'single', resultSetId: 'single-result' }, limited: false, preview: [{ n: 7 }] }],
                    memorySuggestion: {
                        candidateId: candidate.id,
                        sourceKey: candidate.sourceKeys[0],
                        connectionId,
                        target,
                        origin: 'sql',
                        key: 'suggest:' + 'c'.repeat(64),
                        revision: null,
                        knowledgeModelId: model.id,
                        text: corrected,
                    },
                } satisfies SqlHandoffRun);
            }
            expect(input).toEqual({ workId, chatId, sourceMessageId, sourceArtifactId, sql: batch });
            return reply({
                sourceMessageId,
                original,
                results: [
                    { pointer: { ...result, sql: 'SELECT 1', setIndex: 0, resultSetId: 'first' }, limited: false, preview: [{ n: 1 }] },
                    { pointer: result, limited: false, preview: [{ n: 7 }] },
                ],
            });
        }
        if (actionId === 'work.prepareSqlHandoff') {
            prepared++;
            expect(input).toEqual({ source: 'work', workId, chatId, sourceMessageId, items: [{ sourceArtifactId, result, executedSql: batch }] });
            return reply(preview);
        }
        if (actionId === 'work.getSqlHandoff') return reply(preview);
        if (actionId === 'work.listSqlHandoffHistory') {
            const messageId = sent?.messages?.at(-1)?.id;
            expect(input).toEqual({ chatId, messageIds: [messageId] });
            if (!messageId || !turns.length) return reply([{ messageId, available: false }]);
            return reply([
                {
                    messageId,
                    handoffId: preview.handoffId,
                    available: true,
                    source: 'work',
                    items: [
                        {
                            title: 'PR authors',
                            sourceArtifactId,
                            artifactId: 'artifact_new',
                            resultSetId: result.resultSetId,
                            setIndex: 1,
                            originalSql: original.sql,
                            revisedSql: revised,
                            rowCount: 1,
                            resultAvailable: true,
                        },
                    ],
                },
            ] satisfies SqlHandoffHistoryEntry[]);
        }
        return route.fallback();
    });
    await page.route('**/api/chat', async route => {
        const priorId = sent?.messages?.at(-1)?.id;
        sent = route.request().postDataJSON();
        if (++attempts === 1) return route.fulfill({ status: 409, json: { message: 'Retry the failed message' } });
        const turn = sent?.messages?.at(-1);
        expect(turn?.id).toBe(priorId);
        await response;
        if (turn) turns.push(turn);
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + organization + '/work?chat=' + chatId);
    const composer = page.getByTestId('agent-composer');
    const reason = 'Count each author once across the entire period';
    await composer.getByRole('textbox').fill(reason);
    await page.getByTestId('chat-analysis-process').locator(':scope > button').click();
    const tool = page.getByTestId('chat-tool-activity');
    await tool.getByRole('button', { name: /Query data/ }).click();
    await tool.getByRole('button', { name: 'Edit SQL' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit SQL' });
    const handoff = editor.getByRole('button', { name: 'Hand off to Agent' });
    await expect(handoff).toBeDisabled();
    await expect(editor.locator('.monaco-editor')).toBeVisible();
    // The completed correction is saved privately even before handoff.
    const suggestion = editor.getByTestId('candidate');
    await editor.locator('.view-lines').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(revised);
    await expect(suggestion).toHaveCount(0);
    await editor.getByRole('button', { name: 'Run SQL' }).click();
    await expect(suggestion).toContainText(corrected);
    await expect(suggestion).toContainText('Only visible to you');
    await suggestion.getByRole('button', { name: 'Edit', exact: true }).click();
    await suggestion.getByRole('textbox').fill(edited);
    await suggestion.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(suggestion).toContainText(edited);
    await expect(page.locator('[data-work-message="answer"]').getByTestId('candidate')).toContainText(edited);
    expect(saves).toBe(1);
    expect(prepared).toBe(0);
    expect(sent).toBeUndefined();
    await editor.locator('.view-lines').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(batch);
    await editor.getByRole('button', { name: 'Run SQL' }).click();
    await expect(editor.getByRole('checkbox')).toHaveCount(2);
    await expect(suggestion).toHaveCount(0);
    await expect(handoff).toBeDisabled();
    await editor.getByRole('checkbox').last().click();
    await handoff.click();
    await expect(editor).toHaveCount(0);
    const attachment = composer.getByTestId('sql-handoff-attachment');
    await expect(attachment).toContainText('Result 2');
    await expect(attachment).not.toContainText('SELECT 1');
    await expect(composer.getByRole('textbox')).toHaveText(reason);
    expect(sent).toBeUndefined();
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    await send.click();
    await expect.poll(() => sent?.sqlHandoffId).toBe(preview.handoffId);
    expect(sent?.messages?.at(-1)?.metadata?.sqlHandoffId).toBe(preview.handoffId);
    await expect(attachment.getByRole('button', { name: 'Remove SQL changes' })).toBeEnabled();
    await expect(composer.getByRole('textbox')).toHaveText(reason);
    const history = page.getByTestId('sql-handoff-history');
    await expect(history).toHaveCount(0);
    await send.click();
    try {
        // The attachment belongs to the same bubble even before the Agent replies.
        const bubble = page.getByText(reason, { exact: true }).locator('..');
        const toggle = history.getByRole('button', { name: 'SQL changes (1)' });
        await expect(bubble.getByTestId('sql-handoff-history')).toHaveCount(1);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(history.locator('[data-slot="code-block"]')).toHaveCount(0);
        await toggle.press('Enter');
        await expect(history.locator('[data-variant="added"]')).toHaveText(revised);
        await expect(history.locator('[data-variant="removed"]')).toHaveText(original.sql);
        await expect(history).not.toContainText('SELECT 1');
    } finally {
        finish();
    }
    await expect(attachment).toHaveCount(0);
    await expect(history).toContainText('Result 2');
    await page.reload();
    await expect(history).toHaveCount(1);
    const toggle = history.getByRole('button', { name: 'SQL changes (1)' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(history).toContainText(revised);
    await toggle.click();
    await expect(history.locator('[data-variant="added"]')).toHaveCount(0);
    await expect(history).not.toContainText('SELECT 1');
    await expect(page.getByText(reason, { exact: true })).toBeVisible();
    expect(attempts).toBe(2);
});

test('history batches bound revisions, preserves full SQL after result expiry and hides revoked snapshots', async ({ page }) => {
    test.setTimeout(120000);
    const connection = createWorkbenchConnection();
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const connectionId = connection.connection.id;
    const session = { id: 'pr-history', type: 'global', title: 'PR authors', scope: { connectionIds: [connectionId] } };
    const messages = [
        { id: 'plain', role: 'user', parts: [{ type: 'text', text: 'A regular message' }] },
        { id: 'one', role: 'user', metadata: { sqlHandoffId: 'a' }, parts: [{ type: 'text', text: 'Use this revision.' }] },
        { id: 'two', role: 'user', metadata: { sqlHandoffId: 'b' }, parts: [{ type: 'text', text: 'Count all contributors.' }] },
    ];
    const item = {
        title: 'GitHub PRs',
        sourceArtifactId: 'source',
        artifactId: 'a',
        resultSetId: 'set1',
        setIndex: 0,
        originalSql: 'SELECT SUM(authors)\nFROM contributions\nWHERE bot = 0',
        revisedSql: 'SELECT COUNT(DISTINCT author_id)\nFROM contributions\nWHERE bot = 0',
        rowCount: 3,
        resultAvailable: false,
    };
    const filter = "AND repository = '" + 'dory'.repeat(300) + "'";
    const original = item.revisedSql + '\n';
    let attempts = 0;
    let revoked = false;
    let failed = true;
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (value: string) => {
                    document.body.dataset.clipboard = value;
                },
            },
        });
    });
    await page.route('**/api/data-agent', route =>
        route.fulfill({ json: { connections: [{ id: connectionId, name: 'GitHub', type: 'postgres' }], models: [], sessions: [session] } }),
    );
    await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/session/pr-history', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId !== 'work.listSqlHandoffHistory') {
            expect(actionId).not.toMatch(/work\.(getSqlHandoff|prepareSqlHandoff|runHandoffSql)|knowledge\.getProposal/);
            return route.fallback();
        }
        expect(input).toEqual({ chatId: session.id, messageIds: ['one', 'two'] });
        attempts++;
        if (failed) return route.abort('timedout');
        const data: SqlHandoffHistoryEntry[] = revoked
            ? input.messageIds.map((messageId: string) => ({ messageId, available: false }))
            : [
                  {
                      messageId: 'two',
                      handoffId: 'b',
                      available: true,
                      source: 'report',
                      items: [
                          { ...item, artifactId: 'b', resultSetId: 'set2', originalSql: original, revisedSql: original + filter },
                          { ...item, artifactId: 'd', resultSetId: 'set4', setIndex: 1, originalSql: original, revisedSql: original.replace('WHERE bot = 0\n', '') },
                      ],
                  },
                  {
                      messageId: 'one',
                      handoffId: 'a',
                      available: true,
                      source: 'work',
                      items: [item, { ...item, artifactId: 'c', resultSetId: 'set3', setIndex: 1, revisedSql: 'SELECT * FROM distinct_authors' }],
                  },
              ];
        return route.fulfill({ json: { ok: true, data } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + org + '/work?chat=pr-history');
    const cards = page.getByTestId('sql-handoff-history');
    await expect(cards).toHaveCount(2);
    const first = cards.first();
    const retry = first.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    const beforeRetry = attempts;
    failed = false;
    await retry.click();
    await first.getByRole('button', { name: 'SQL changes (2)' }).click();
    const secondToggle = cards.last().getByRole('button', { name: 'SQL changes (2)' });
    await expect(secondToggle).toHaveAttribute('aria-expanded', 'false');
    await secondToggle.click();
    await expect(first).toContainText('Result no longer available');
    await expect(first.locator('[data-variant="added"]')).toHaveText(['SELECT COUNT(DISTINCT author_id)', 'SELECT * FROM distinct_authors']);
    await expect(first.locator('[aria-label="Changed SQL lines"]').first()).not.toContainText('WHERE bot');
    const diffs = cards.last().locator('[aria-label="Changed SQL lines"]');
    await expect(diffs.first().locator('[data-slot="code-block-line"]')).toHaveText([filter]);
    await expect(diffs.last().locator('[data-slot="code-block-line"]')).toHaveText(['WHERE bot = 0']);
    await expect(diffs.first().locator('[data-variant="removed"]')).toHaveCount(0);
    await expect(diffs.last().locator('[data-variant="added"]')).toHaveCount(0);
    await first.getByRole('button', { name: 'Compare full queries' }).first().click();
    await expect(first.locator('[aria-label="Revised SQL"]')).toContainText('WHERE bot = 0');
    await first.getByRole('button', { name: 'Copy Original SQL' }).click();
    await expect.poll(() => page.locator('body').getAttribute('data-clipboard')).toBe(item.originalSql);
    await first.getByRole('button', { name: 'Copy Revised SQL' }).click();
    await expect.poll(() => page.locator('body').getAttribute('data-clipboard')).toBe(item.revisedSql);
    expect(attempts).toBe(beforeRetry + 1);
    for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
        await page.setViewportSize({ width: dark ? 480 : 1280, height: 950 });
        await expect(diffs.first()).toBeVisible();
        await expect.poll(() => diffs.first().evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth)).toBe(true);
    }
    revoked = true;
    await page.reload();
    await expect(cards).toHaveText(['SQL changes unavailable', 'SQL changes unavailable']);
    await expect(page.getByText('A regular message', { exact: true })).toBeVisible();
    await expect(page.getByText(/SELECT COUNT/)).toHaveCount(0);
});
