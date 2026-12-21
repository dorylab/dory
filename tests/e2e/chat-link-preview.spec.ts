import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

async function openConversation(page: Page, extra = false) {
    const connection = createWorkbenchConnection();
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    const session = { id: 'github-saved', title: 'GitHub · PR authors', type: 'global', scope: { connectionIds: [connection.connection.id] } };
    const answer = [
        '[SQL results](dory://evidence/author-count) · [Coverage](dory://artifacts/coverage) · [RULES.md · v1](/' + org + '/knowledge/kb?tab=documents&file=rules&sourceVersion=1)',
        '[Read more](https://docs.example.org/prs) · [Refuses framing](https://docs.example.org/noembed)',
        '[Evidence group](dory://evidence-group/authors) · [Run](/' + org + '/agent-runs/gh) · [Report](/' + org + '/reports/r?revision=3)',
        '`[literal](dory://evidence/never)`',
        ...(extra
            ? [
                  '[Missing version](dory://knowledge/kb/sources/rules?sourceVersion=7) · [Cross tenant](/not-this-team/artifacts/a) · [Guide](dory://knowledge/kb/guide) · dory://work/github-saved',
              ]
            : []),
    ].join('\n\n');
    await page.route('**/api/data-agent', route =>
        route.fulfill({ json: { connections: [{ id: connection.connection.id, name: 'GitHub', type: 'postgres' }], models: [], sessions: [session] } }),
    );
    await page.route('**/api/work-documents?*', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/session/github-saved', route =>
        route.fulfill({
            json: {
                code: 0,
                data: {
                    session,
                    messages: [
                        ...(extra
                            ? [
                                  {
                                      id: 'first',
                                      role: 'user',
                                      metadata: { references: [{ kind: 'artifact', id: 'coverage', title: 'Evidence from user' }] },
                                      parts: [{ type: 'text', text: 'Check dory://evidence/author-count and `dory://evidence/do-not-open`.' }],
                                  },
                              ]
                            : []),
                        { id: 'edit', role: 'user', metadata: { sqlHandoffId: 'sent' }, parts: [{ type: 'text', text: 'Continue with the edited SQL.' }] },
                        { id: 'reply', role: 'assistant', metadata: { userMessageId: 'edit', reportDocumentId: 'r', reportRevision: 3 }, parts: [{ type: 'text', text: answer }] },
                    ],
                },
            },
        }),
    );
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        const send = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        if (actionId === 'knowledge.getProposal')
            return send({
                status: 'ready',
                canWrite: true,
                proposals: [{ id: 'saved', status: 'saved', payload: { title: 'Unique PR authors' }, receipt: { knowledgeModelId: 'kb', sourceId: 'rules', revision: 1 } }],
            });
        if (actionId === 'work.listSqlHandoffHistory')
            return send([
                {
                    messageId: 'edit',
                    available: true,
                    handoffId: 'sent',
                    source: 'work',
                    items: [
                        {
                            title: 'PR authors',
                            sourceArtifactId: 'before',
                            artifactId: 'author-count',
                            setIndex: 0,
                            resultSetId: 'new',
                            originalSql: 'SELECT SUM(day_count)\nFROM prs',
                            revisedSql: 'SELECT COUNT(DISTINCT author_id)\nFROM prs',
                            rowCount: 3,
                            resultAvailable: true,
                        },
                    ],
                },
            ]);
        if (actionId === 'knowledge.get') return send({ businessContextMd: 'Read [the coverage](dory://evidence/coverage)' });
        if (actionId === 'knowledge.listVersions')
            return send({
                current: 2,
                canRestore: true,
                versions: [2, 1].map(revision => ({ revision, fileName: 'RULES.md', createdAt: '2026-12-01T10:00:00.000Z', origin: 'proposal' })),
            });
        if (actionId === 'knowledge.getVersion')
            return send({
                revision: input.revision,
                fileName: 'RULES.md',
                contentText: input.revision === 1 ? 'Each author counts once' : 'New rules',
                sqlExample: { sql: 'SELECT DISTINCT author_id FROM prs' },
            });
        if (actionId === 'artifact.get')
            return send({
                id: input.artifactId,
                title: input.artifactId === 'coverage' ? 'Coverage data' : 'PR authors',
                type: 'result_set',
                status: 'ready',
                resultSet: { sql: 'SELECT COUNT(DISTINCT author_id) FROM prs' },
                sourceResultSetId: input.artifactId,
                rowCount: 3,
                workspaceTarget: { connectionId: connection.connection.id },
            });
        if (actionId === 'resultSet.rows.read' && extra)
            return send({ rowCount: 101, columns: [{ name: 'repo' }], rows: [{ repo: input.offset === 100 ? 'last/repo' : 'first/repo' }], dataAvailability: 'full' });
        if (actionId === 'resultSet.rows.read')
            return send({
                rowCount: 3,
                columns: [{ name: 'repo' }, { name: 'authors' }],
                rows: [
                    { repo: 'openclaw/openclaw', authors: 36 },
                    { repo: 'ggml-org/llama.cpp', authors: 10 },
                    { repo: 'ollama/ollama', authors: 3 },
                ],
                dataAvailability: 'full',
            });
        return route.fallback();
    });
    await page.route('**/api/chat/run-activity?*', route => route.fulfill({ json: { work: { workId: 'gh', title: 'GitHub analysis', status: 'completed' }, events: [] } }));
    await page.route('**/api/work-documents/r?revision=3', route =>
        route.fulfill({
            json: {
                document: {
                    id: 'r',
                    title: 'Pinned report',
                    revision: 3,
                    version: 2,
                    content: {
                        markdown: 'Historical findings',
                        evidence: [{ artifactId: 'author-count', title: 'Period authors', sql: 'SELECT COUNT(DISTINCT author_id) FROM prs' }],
                        evidenceGroups: [{ id: 'authors', references: [{ artifactId: 'author-count' }] }],
                    },
                },
            },
        }),
    );
    await page.goto('/' + org + '/work?chat=github-saved');
    await expect(page.getByText('Continue with the edited SQL.')).toBeVisible();
}
test('chat previews evidence and the saved knowledge version, preserving the draft and focus', async ({ page }) => {
    await openConversation(page);
    const composer = page.getByTestId('agent-composer').getByRole('textbox');
    await composer.fill('Do not discard my draft');
    const url = page.url();
    const dialog = page.getByRole('dialog');
    const sql = page.getByText('SQL results', { exact: true });
    await expect(page.getByText(/\[blocked\]/)).toHaveCount(0);
    await sql.focus();
    await sql.press('Enter');
    await expect(dialog.getByText('openclaw/openclaw')).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'View artifact' })).toHaveAttribute('href', /artifacts\/author-count$/);
    await page.keyboard.press('Escape');
    await expect(sql).toBeFocused();
    for (const label of ['RULES.md · v1', /Saved.*Unique PR authors/]) {
        await page.getByText(label, { exact: true }).first().click();
        await expect(dialog).toContainText('Each author counts once');
        await expect(dialog.getByRole('button', { name: 'Review restoration' })).toHaveCount(0);
        await expect(dialog.getByRole('link', { name: /v1/ })).toHaveAttribute('href', /sourceVersion=1/);
        await page.keyboard.press('Escape');
    }
    await expect(page).toHaveURL(url);
    await expect(composer).toHaveText('Do not discard my draft');
    await page.reload();
    await page.getByText('Coverage', { exact: true }).click();
    await expect(dialog).toContainText('Coverage data');
});

test('external links prefer a sandboxed viewer, with a permanent escape and a modifier for a single new tab', async ({ page, context }) => {
    await context.route('https://docs.example.org/**', route =>
        route.fulfill({
            headers: route.request().url().endsWith('noembed') ? { 'content-security-policy': "frame-ancestors 'none'" } : {},
            contentType: 'text/html',
            body: '<p>External documentation</p>',
        }),
    );
    await openConversation(page);
    const original = page.url();
    const link = page.getByRole('link', { name: 'Read more' });
    await link.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.frameLocator('iframe').getByText('External documentation')).toBeVisible();
    await expect(dialog.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
    await expect(dialog.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', 'https://docs.example.org/prs');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Refuses framing' }).click();
    await expect(dialog.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', 'https://docs.example.org/noembed');
    await expect(page).toHaveURL(original);
    await page.keyboard.press('Escape');
    const popup = context.waitForEvent('page');
    await link.click({ modifiers: ['Meta'] });
    const tab = await popup;
    await expect(tab).toHaveURL('https://docs.example.org/prs');
    expect(context.pages()).toHaveLength(2);
    await expect(dialog).toHaveCount(0);
    await tab.close();
});

test('report evidence groups are scoped to the linked revision and run links remain read-only', async ({ page }) => {
    await openConversation(page);
    const dialog = page.getByRole('dialog');
    const url = page.url();
    await page.getByRole('link', { name: 'Evidence group' }).click();
    await expect(dialog).toContainText('Period authors');
    await expect(dialog.getByRole('link', { name: 'Open in report' })).toHaveAttribute('href', /reports\/r\?revision=3$/);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Report', exact: true }).click();
    await expect(dialog).toContainText('Historical findings');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Run', exact: true }).click();
    await expect(dialog).toContainText('GitHub analysis');
    await expect(dialog.getByRole('link', { name: 'View run' })).toHaveAttribute('href', /agent-runs\/gh$/);
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(url);
});

test('user and assistant links, nested guide links and saved result pages keep their own targets', async ({ page }) => {
    await openConversation(page, true);
    const original = page.url();
    const dialog = page.getByRole('dialog');
    await expect(page.getByRole('link', { name: /do-not-open|never/ })).toHaveCount(0);
    await page.getByRole('link', { name: 'dory://evidence/author-count' }).click();
    await expect(dialog).toContainText('first/repo');
    await dialog.getByRole('button', { name: /Next/ }).click();
    await expect(dialog).toContainText('last/repo');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: '@Evidence from user' }).click();
    await expect(dialog).toContainText('Coverage data');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'dory://work/github-saved' }).click();
    await expect(dialog.getByRole('link', { name: 'Open work' })).toHaveAttribute('href', /work\?chat=github-saved$/);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Guide', exact: true }).click();
    await dialog.getByRole('link', { name: 'the coverage' }).click();
    await expect(dialog.last()).toContainText('Coverage data');
    await page.keyboard.press('Escape');
    await expect(dialog.getByRole('link', { name: 'the coverage' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(original);
});

test('missing editions and cross-organization links never show current or cached contents', async ({ page }) => {
    await openConversation(page, true);
    const original = page.url();
    const dialog = page.getByRole('dialog');
    await page.getByText('RULES.md · v1', { exact: true }).click();
    await expect(dialog).toContainText('Each author counts once');
    await page.keyboard.press('Escape');
    for (const label of ['Missing version', 'Cross tenant']) {
        await page.getByRole('link', { name: label }).click();
        await expect(dialog.getByRole('alert')).toContainText(/unavailable/);
        await expect(dialog).not.toContainText(/New rules|Each author counts once/);
        await expect(dialog.getByRole('link')).toHaveCount(0);
        await page.keyboard.press('Escape');
    }
    await expect(page).toHaveURL(original);
});
