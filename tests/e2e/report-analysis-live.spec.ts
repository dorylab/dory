import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect } from '@playwright/test';
import { test, expectAppHealthy } from './fixtures';

test.use({ actionTimeout: 15000 });

// Uses the real action router, metadata DB, SQLite driver and result store. No route mocks.
test('real report analysis edits, runs, applies, refreshes and saves an immutable version', async ({ page, appErrors }, testInfo) => {
    test.setTimeout(240000);
    const directory = path.resolve('apps/web/.tmp/report-analysis-fixtures');
    fs.mkdirSync(directory, { recursive: true });
    const filename = path.join(directory, `customers-${Date.now()}.sqlite`);
    const sqlite = new Database(filename);
    sqlite.exec('CREATE TABLE customers (id INTEGER, active INTEGER); INSERT INTO customers VALUES (1,1),(2,1),(3,0);');
    sqlite.close();
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/')[1];
    const fixture = await page.evaluate(
        async ({ organization, filename }) => {
            const action = async (actionId: string, input: unknown) => {
                const response = await fetch('/api/actions/execute', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ actionId, input, organizationId: organization }),
                });
                const body = await response.json();
                if (!body.ok) throw new Error(`${actionId}: ${JSON.stringify(body)}`);
                return body.data;
            };
            const connection = await action('connection.create', {
                payload: {
                    connection: {
                        type: 'sqlite',
                        engine: 'sqlite',
                        name: `Report analysis ${Date.now()}`,
                        host: null,
                        port: null,
                        database: 'main',
                        path: filename,
                        status: 'Connected',
                        environment: 'test',
                        tags: 'blue',
                    },
                    identities: [],
                    ssh: null,
                },
            });
            const connectionId = connection.connection.id;
            const first = await action('query.execute', {
                connectionId,
                database: 'main',
                sql: 'SELECT COUNT(*) AS count FROM customers',
                sessionId: crypto.randomUUID(),
                source: 'sql-console',
                limit: 1000,
            });
            const connection2 = await action('connection.create', {
                payload: { connection: { ...connection.connection, id: undefined, name: `Activity source ${Date.now()}`, path: filename }, identities: [], ssh: null },
            });
            const second = await action('query.execute', {
                connectionId: connection2.connection.id,
                database: 'main',
                sql: 'SELECT active, COUNT(*) AS count FROM customers GROUP BY active',
                sessionId: crypto.randomUUID(),
                source: 'sql-console',
                limit: 1000,
            });
            const artifactId = `artifact_${first.queryResultSets[0].resultSetId}`;
            const groupArtifactId = `artifact_${second.queryResultSets[0].resultSetId}`;
            const created = await action('report.create', {
                requestId: crypto.randomUUID(),
                title: 'Live customer analysis',
                body: '# Customers\n\nThere are three customers.\n\n<Metric source="metric" />\n\n<DataTable source="table" />\n\n<Chart source="chart" />',
                scope: { connectionMode: 'manual', connectionIds: [connectionId, connection2.connection.id], knowledgeMode: 'auto', knowledgeModelId: null },
                visuals: [
                    { id: 'metric', title: 'Customer count', type: 'metric', evidenceId: artifactId, metric: { column: 'count', rowIndex: 0 } },
                    { id: 'table', title: 'Customer total', type: 'table', evidenceId: artifactId },
                    { id: 'chart', title: 'Activity', type: 'chart', evidenceId: groupArtifactId, chart: { type: 'bar', xKey: 'active', yKey: 'count' } },
                ],
            });
            const report = await action('report.update', {
                documentId: created.document.id,
                expectedRevision: created.document.revision,
                title: created.document.title,
                body: created.document.content.body.replace(
                    'There are three customers.',
                    'There are three customers. [Evidence](dory://evidence-group/one)\n\nThe original total is three. [Evidence](dory://evidence-group/two)',
                ),
                visuals: created.document.content.visuals,
                evidenceGroups: ['one', 'two'].map(id => ({ id, references: [{ artifactId, explanation: 'Customer count for the same source.' }] })),
                reviewedEvidenceGroupIds: ['one', 'two'],
            });
            return {
                reference: {
                    documentId: report.document.id,
                    artifactId,
                    revision: report.document.revision,
                    snapshotId: report.document.content.evidence.find((e: { artifactId: string }) => e.artifactId === artifactId).snapshotId,
                },
                groupArtifactId,
                groupConnectionId: connection2.connection.id,
                countTitle: report.document.content.evidence.find((e: { artifactId: string }) => e.artifactId === artifactId).title,
                groupTitle: report.document.content.evidence.find((e: { artifactId: string }) => e.artifactId === groupArtifactId).title,
            };
        },
        { organization, filename },
    );
    let executed = 0;
    page.on('request', request => {
        if (request.url().includes('/api/actions/execute') && request.postDataJSON()?.actionId === 'report.workspace.execute') executed++;
    });
    const ref = fixture.reference;
    await page.goto(`/${organization}/reports/${ref.documentId}`);
    await page.getByRole('link', { name: 'View evidence · 1', exact: true }).first().click();
    const evidenceDialog = page.getByTestId('report-evidence-panel');
    await evidenceDialog.getByRole('button', { name: /Customer count for the same source/ }).click();
    await expect(evidenceDialog.getByText('1 row · Complete result', { exact: true })).toBeVisible();
    await expect(evidenceDialog.getByRole('button', { name: /Full result/ })).toHaveCount(0);
    await expect(evidenceDialog.getByRole('link', { name: 'Edit SQL', exact: true })).toHaveAttribute('href', /groupId=one/);
    await page.keyboard.press('Escape');
    await expect(evidenceDialog).toBeHidden();
    const metric = page.locator('[id="visual:metric"]');
    const liveSnapshot = page.waitForResponse(response => new URL(response.url()).pathname === '/api/works/report_' + ref.documentId + '/snapshot', { timeout: 30_000 });
    await metric.hover();
    await metric.getByRole('button', { name: 'Open SQL workspace', exact: true }).click();
    await expect(page).toHaveURL(/componentId=metric/, { timeout: 30_000 });
    await expect(page.getByTestId('report-updates')).toBeVisible();
    expect(await (await liveSnapshot).json()).toMatchObject({ code: 0, data: { snapshot: expect.any(Object) } });
    // The report opens the live run. The versioned artifact URL opens the snapshot editor.
    await page.goto(`/${organization}/reports/${ref.documentId}/workspace/${ref.artifactId}?revision=${ref.revision}&snapshot=${ref.snapshotId}&componentId=metric`);
    const workspace = page.getByTestId('report-workspace');
    await expect(workspace).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Report snapshot', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled();
    expect(executed).toBe(0);
    await page.getByRole('tab', { name: fixture.groupTitle }).click();
    const columnsRequest = page.waitForRequest(
        request =>
            request.url().includes('/api/actions/execute') &&
            request.postDataJSON()?.actionId === 'schema.describeTable' &&
            request.postDataJSON()?.input.connectionId === fixture.groupConnectionId,
    );
    await page.getByTestId('sql-source-sidebar').getByRole('button', { name: 'Expand customers columns', exact: true }).click();
    await columnsRequest;
    await expect(page.getByTestId('sql-source-sidebar').getByText('active', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: fixture.countTitle }).click();
    await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__?.getValue())).toContain('COUNT(*)');
    await page.evaluate(() => window.__DORY_E2E_MONACO__!.setValue('SELECT COUNT(*) AS count FROM customers WHERE active = 1'));
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByTestId('report-workspace-result').getByText('2', { exact: true })).toBeVisible();
    const canvas = page.getByTestId('report-canvas');
    const place = page.getByRole('button', { name: 'Place in report', exact: true });
    const update = page.getByRole('button', { name: 'Update report', exact: true });
    const table = canvas.locator('[data-canvas-block="table"]');
    await expect(update).toBeDisabled();
    await place.click();
    await table.getByRole('button', { name: 'Update this table', exact: true }).click();
    const confirmation = page.getByRole('dialog').last();
    await expect(confirmation).toContainText('Customer total');
    await confirmation.getByRole('button', { name: 'Update this table', exact: true }).click();
    await expect(table.getByText('2', { exact: true })).toBeVisible();
    await expect(canvas.locator('[data-canvas-block="metric"]')).toContainText('3');
    await expect(page.getByText('Missing report snapshot.', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Duplicate query', exact: true }).click();
    const copy = page.getByRole('tab', { name: fixture.countTitle + ' (copy)' });
    await expect(copy).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => page.evaluate(() => window.__DORY_E2E_MONACO__?.getValue())).toContain('WHERE active');
    // Place two independent runs of the same query. Re-running must not rewrite earlier snapshots.
    for (const value of [4, 5]) {
        await page.evaluate(value => window.__DORY_E2E_MONACO__!.setValue('SELECT ' + value + ' AS count'), value);
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await expect(page.getByTestId('report-workspace-result').getByText(String(value), { exact: true })).toBeVisible();
        await place.click();
        await canvas.getByRole('button', { name: 'Insert here', exact: true }).last().click();
        await expect(canvas.getByRole('article').last()).toContainText(String(value));
    }
    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible();
    await page.reload();
    await expect(table.getByText('2', { exact: true })).toBeVisible();
    await expect(canvas.getByRole('article').last()).toContainText('5');
    expect(executed).toBe(3);
    await page.screenshot({ path: testInfo.outputPath('report-analysis-workspace.png'), fullPage: true });
    await update.click();
    const review = page.getByRole('dialog').last();
    const save = review.getByRole('button', { name: 'Update report', exact: true });
    await expect(save).toBeDisabled();
    await review.getByRole('checkbox', { name: /I have checked/ }).check();
    await save.click();
    await expect(page.getByRole('checkbox', { name: /I have checked/ })).toBeHidden();
    await expect(page.getByRole('button', { name: '0 changes', exact: true })).toBeVisible();
    const versions = await page.evaluate(
        async ({ organization, ref }) => {
            const action = async (input: unknown) => {
                const response = await fetch('/api/actions/execute', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ organizationId: organization, actionId: 'report.get', input }),
                });
                return (await response.json()).data.document;
            };
            return { old: await action({ documentId: ref.documentId, revision: ref.revision }), latest: await action({ documentId: ref.documentId }) };
        },
        { organization, ref },
    );
    expect(versions.old.content.evidence.find((e: { artifactId: string }) => e.artifactId === ref.artifactId).rows[0].count).toBe('3');
    expect(versions.latest.content.evidence.some((e: { rows: { count: number }[] }) => e.rows.length === 1 && Number(e.rows[0].count) === 2)).toBe(true);
    expect(versions.latest.content.body).toContain('There are three customers.');
    expect(versions.latest.revision).toBeGreaterThan(ref.revision);
    for (const value of [4, 5]) {
        expect(versions.latest.content.evidence.some((e: { rows: { count: number }[] }) => e.rows.length === 1 && Number(e.rows[0].count) === value)).toBe(true);
    }
    expect(versions.latest.content.evidenceGroups[0].references[0].artifactId).toBe(ref.artifactId);
    expect(versions.latest.content.evidenceGroups[1].references[0].artifactId).toBe(ref.artifactId);
    expect(versions.old.content.evidenceGroups[0].references[0].artifactId).toBe(ref.artifactId);
    expect(versions.latest.content.visuals.find((v: { id: string }) => v.id === 'metric').evidenceId).not.toBe(
        versions.latest.content.visuals.find((v: { id: string }) => v.id === 'table').evidenceId,
    );
    expect(versions.latest.content.workspaceOrigin.baseRevision).toBe(ref.revision);
    await page.screenshot({ path: testInfo.outputPath('saved-analysis-report.png'), fullPage: true });
    await page.goto(`/${organization}/reports/${ref.documentId}/workspace/${ref.artifactId}?revision=${ref.revision}&snapshot=${ref.snapshotId}`);
    await page.getByRole('tab', { name: 'Report snapshot', exact: true }).click();
    await expect(page.getByTestId('report-workspace-result').getByText('3', { exact: true })).toBeVisible();
    await expectAppHealthy(appErrors);
});
