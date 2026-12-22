import { openDataSources } from './helpers/navigation';
import { expect, type Route } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';

const coverage = {
    tables: 'complete',
    columns: 'complete',
    indexes: 'complete',
    constraints: 'complete',
    views: 'complete',
    statistics: 'complete',
} as const;

const summary = {
    totalChanges: 2,
    breakingChanges: 1,
    added: 1,
    removed: 0,
    modified: 1,
    renamed: 0,
    highRisk: 1,
    mediumRisk: 0,
    lowRisk: 1,
    unknownRisk: 0,
    readiness: 'unsafe',
} as const;

const changes = [
    {
        changeId: 'chg_email_type',
        objectType: 'column',
        objectPath: 'public.users.email',
        changeType: 'modified',
        attribute: 'dataType',
        currentValue: 'varchar(100)',
        desiredValue: 'varchar(255)',
        riskLevel: 'low',
        breaking: false,
        riskReason: 'Character length is widened.',
        estimatedRows: 2_300_000,
        tableBytes: 98_000_000,
        indexScans: null,
        statisticsSource: 'catalog_estimate',
        changeCount: 1,
    },
    {
        changeId: 'chg_orders_pk',
        objectType: 'constraint',
        objectPath: 'public.orders.orders_pkey',
        changeType: 'removed',
        attribute: null,
        currentValue: 'PRIMARY KEY (id)',
        desiredValue: null,
        riskLevel: 'high',
        breaking: true,
        riskReason: 'Removing a primary key can break references and identity assumptions.',
        estimatedRows: 23_000_000,
        tableBytes: 840_000_000,
        indexScans: 812_044,
        statisticsSource: 'catalog_estimate',
        changeCount: 1,
    },
];

function connection(id: string, name: string, database: string, environment: string, type = 'postgres') {
    const now = new Date('2026-07-23T04:00:00.000Z').toISOString();
    return {
        connection: {
            id,
            type,
            engine: type,
            name,
            description: null,
            host: 'localhost',
            port: type === 'postgres' ? 5432 : 3306,
            database,
            status: 'Connected',
            environment,
            tags: '',
            configVersion: 1,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            lastUsedAt: null,
            lastCheckStatus: 'ok',
            lastCheckAt: now,
            lastCheckLatencyMs: 4,
            lastCheckError: null,
        },
        identities: [
            {
                id: `${id}_identity`,
                name: 'Default',
                username: 'dory',
                role: null,
                isDefault: true,
                database,
                enabled: true,
                status: 'active',
            },
        ],
        ssh: null,
    };
}

function comparisonRun(
    id: string,
    comparisonId: string,
    options: {
        status?: 'running' | 'success' | 'failed';
        aiReviewStatus?: 'pending' | 'running' | 'success' | 'failed' | 'unavailable' | 'not_needed';
        failureMessage?: string | null;
    } = {},
) {
    return {
        id,
        organizationId: 'org_mock',
        comparisonId,
        createdByUserId: 'user_mock',
        actorType: 'user',
        workId: null,
        status: options.status ?? 'success',
        configurationSnapshot: {
            version: 1,
            configurationVersion: 1,
            name: 'Production vs Staging',
            source: { connectionId: 'conn_prod', identityId: 'conn_prod_identity', database: 'app_prod' },
            target: { connectionId: 'conn_staging', identityId: 'conn_staging_identity', database: 'app_staging' },
            schemaFilter: ['public'],
            objectTypes: ['table', 'column', 'index', 'constraint', 'view'],
            dialectFamily: 'postgres',
        },
        coverage: options.status === 'failed' ? null : coverage,
        summary: options.status === 'failed' ? null : summary,
        sourceSnapshotHash: options.status === 'failed' ? null : 'source_hash',
        targetSnapshotHash: options.status === 'failed' ? null : 'target_hash',
        artifactRef: options.status === 'failed' ? null : { version: 1 },
        resultSetId: options.status === 'failed' ? null : 'rs_schema_diff',
        aiReviewStatus: options.aiReviewStatus ?? 'pending',
        aiReview: null,
        aiReviewError: options.aiReviewStatus === 'unavailable' ? 'WORK_MODEL_UNAVAILABLE' : null,
        failureCode: options.status === 'failed' ? 'connection_failed' : null,
        failureMessage: options.failureMessage ?? null,
        startedAt: '2026-07-23T04:00:00.000Z',
        updatedAt: '2026-07-23T04:00:03.000Z',
        completedAt: options.status === 'running' ? null : '2026-07-23T04:00:03.000Z',
    };
}

function comparisonRecord(id: string, run = comparisonRun('cmprun_1', id)) {
    return {
        id,
        organizationId: 'org_mock',
        createdByUserId: 'user_mock',
        name: 'Production vs Staging',
        kind: 'schema',
        sourceEndpoint: { connectionId: 'conn_prod', identityId: 'conn_prod_identity', database: 'app_prod' },
        targetEndpoint: { connectionId: 'conn_staging', identityId: 'conn_staging_identity', database: 'app_staging' },
        schemaFilter: ['public'],
        objectTypes: ['table', 'column', 'index', 'constraint', 'view'],
        dialectFamily: 'postgres',
        configurationVersion: 1,
        latestRunId: run.id,
        latestSuccessfulRunId: run.status === 'success' ? run.id : null,
        createdAt: '2026-07-23T04:00:00.000Z',
        updatedAt: '2026-07-23T04:00:03.000Z',
        latestRun: run,
        latestSuccessfulRun: run.status === 'success' ? run : null,
    };
}

async function actionResponse(route: Route, data: unknown) {
    await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
            ok: true,
            data,
            execution: {
                requestId: 'schema-compare-e2e',
                actionId: 'mock',
                durationMs: 1,
            },
        }),
    });
}

test('Data Tools and both connection menus open the correct form and scope the source', async ({ page, appErrors }) => {
    const connections = [
        connection('conn_prod', 'Production', 'app_prod', 'prod'),
        connection('conn_staging', 'Staging', 'app_staging', 'staging'),
        connection('conn_sqlite', 'SQLite QA', 'app_qa', 'qa', 'sqlite'),
        connection('conn_doris', 'Warehouse', 'warehouse', 'qa', 'doris'),
    ];
    await page.route('**/api/actions/execute', route => {
        const { actionId } = route.request().postDataJSON();
        if (actionId === 'connection.list') return actionResponse(route, { connections });
        if (actionId === 'schema.listDatabases') return actionResponse(route, { databases: [] });
        return route.continue();
    });
    await page.goto('/');
    await openDataSources(page);
    const url = page.url();
    const card = page.locator('[data-connection-id="conn_prod"]');
    await page.getByRole('button', { name: 'Data Tools', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Comparisons', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Migration', exact: true }).click();
    await expect(page.getByTestId('migration-source')).toBeVisible();
    await expect(page.getByTestId('migration-source')).not.toContainText('Production');
    const databases = page.getByText('Supported databases', { exact: true }).locator('..');
    await expect(databases).toContainText('Apache Doris');
    await expect(databases).toContainText('PostgreSQL');
    await expect(databases).toContainText('SQLite');
    await expect(databases).not.toContainText('Oracle');
    await page.goto(url);
    await page.locator('[data-connection-id="conn_doris"]').click({ button: 'right' });
    const compare = page.getByRole('menuitem', { name: 'Compare with…' });
    await expect(compare).toBeDisabled();
    await compare.hover();
    await expect(page.getByRole('tooltip')).toContainText('does not support schema comparison');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await card.click({ button: 'right' });
    await expect(compare).toBeEnabled();
    const items = await page.getByRole('menuitem').allTextContents();
    await compare.click();
    await expect(page.getByTestId('source-connection')).toContainText('Production');
    await expect(page.locator('#source-database')).toHaveValue('app_prod');
    await page.goto(url);
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(items);
    await page.getByRole('menuitem', { name: 'Migrate to…' }).click();
    await expect(page.getByTestId('migration-source')).toHaveText('Production');
    const targets = page.getByText('Compatible target databases', { exact: true }).locator('..');
    await expect(targets).toContainText('Neon, PostgreSQL, Supabase');
    await page.getByTestId('migration-target').click();
    await expect(page.getByRole('option')).toHaveText(['Staging']);
    await page.keyboard.press('Escape');
    await page.getByTestId('migration-source').click();
    await page.getByRole('option', { name: 'SQLite QA' }).click();
    await expect(page.getByTestId('migration-target')).toBeDisabled();
    await expect(targets).toContainText('SQLite');
    await expect(targets).not.toContainText('PostgreSQL');
    await expect(page.getByText('Add another connection with the same database dialect to migrate.')).toBeVisible();
    await page.goto(url.replace(/connections$/, 'migrations?sourceConnectionId=removed'));
    await expect(page.getByText('The source is unavailable. Choose another connection.')).toBeVisible();

    const access = await (await page.request.get('/api/organization/access')).json();
    access.data.access.permissions.comparison.write = false;
    access.data.access.permissions.sql.write = false;
    await page.route('**/api/organization/access*', route => route.fulfill({ json: access }));
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(url);
    await page.getByRole('button', { name: 'Data Tools', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Comparisons', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Migration', exact: true })).toHaveCount(0);
    await card.getByRole('button', { name: 'More actions' }).press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Open SQL Console' })).toBeVisible();
    await expect(compare).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Migrate to…' })).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('saved Comparisons support create, AI recovery, immutable Run history, Diff views, editing, and themes', async ({ page, appErrors }) => {
    const connections = [
        connection('conn_prod', 'Production', 'app_prod', 'prod'),
        connection('conn_staging', 'Staging', 'app_staging', 'staging'),
        connection('conn_mysql', 'MySQL QA', 'app_qa', 'qa', 'mysql'),
    ];
    const historical = comparisonRecord('cmp_history', comparisonRun('cmprun_history', 'cmp_history', { aiReviewStatus: 'success' }));
    let created = comparisonRecord('cmp_new');
    let runs = [created.latestRun];
    let reviewAttempts = 0;
    let updateCalled = false;
    const resultSetInputs: Array<Record<string, unknown>> = [];
    const actionOrganizations: Array<{ actionId: string; organizationId?: string }> = [];

    await page.route('**/api/ai/availability?purpose=default', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
    await page.route('**/api/actions/execute', async route => {
        const body = route.request().postDataJSON() as { actionId: string; input?: Record<string, unknown>; organizationId?: string };
        actionOrganizations.push({
            actionId: body.actionId,
            organizationId: body.organizationId,
        });
        switch (body.actionId) {
            case 'connection.list':
                await actionResponse(route, { connections });
                return;
            case 'comparison.list':
                await actionResponse(route, { rows: [historical], total: 1 });
                return;
            case 'comparison.create':
                await actionResponse(route, {
                    comparison: created,
                    run: created.latestRun,
                    result: { version: 1, family: 'postgres', currentHash: 'a', desiredHash: 'b', coverage, summary, changes: [], warnings: [] },
                    topChanges: [],
                });
                return;
            case 'comparison.get':
                await actionResponse(route, body.input?.comparisonId === historical.id ? historical : created);
                return;
            case 'comparison.run.list':
                await actionResponse(route, { rows: body.input?.comparisonId === historical.id ? [historical.latestRun] : runs, total: runs.length });
                return;
            case 'comparison.run.get':
                await actionResponse(route, runs.find(run => run.id === body.input?.runId) ?? created.latestRun);
                return;
            case 'comparison.run.create': {
                const nextRun = comparisonRun('cmprun_2', created.id, { aiReviewStatus: 'not_needed' });
                nextRun.summary = { ...summary, totalChanges: 0, breakingChanges: 0, added: 0, modified: 0, highRisk: 0, lowRisk: 0, readiness: 'compatible' };
                runs = [nextRun, ...runs];
                created = { ...created, latestRunId: nextRun.id, latestSuccessfulRunId: nextRun.id, latestRun: nextRun, latestSuccessfulRun: nextRun };
                await actionResponse(route, { comparison: created, run: nextRun, result: null, topChanges: [] });
                return;
            }
            case 'comparison.update':
                updateCalled = true;
                created = { ...created, name: String(body.input?.name ?? created.name) };
                await actionResponse(route, { comparison: created, run: null, result: null, topChanges: [] });
                return;
            case 'comparison.run.aiReview':
                reviewAttempts += 1;
                if (reviewAttempts <= 2) {
                    const unavailable = { ...created.latestRun, aiReviewStatus: 'unavailable', aiReviewError: 'WORK_MODEL_UNAVAILABLE' };
                    created = { ...created, latestRun: unavailable, latestSuccessfulRun: unavailable };
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ ok: false, code: 'ACTION_EXECUTION_FAILED', message: 'WORK_MODEL_UNAVAILABLE' }),
                    });
                    return;
                }
                const review = {
                    summary: 'The primary-key removal is unsafe; the email widening is compatible.',
                    deploymentNotes: ['Review foreign-key consumers before deployment.'],
                    risks: [{ changeId: 'chg_orders_pk', explanation: 'This removes the orders primary key.' }],
                    recommendations: ['Keep the existing primary key.'],
                    limitations: ['Statistics are catalog estimates.'],
                    generatedAt: '2026-07-23T04:02:00.000Z',
                };
                const reviewed = { ...created.latestRun, aiReviewStatus: 'success', aiReviewError: null, aiReview: review };
                created = { ...created, latestRun: reviewed, latestSuccessfulRun: reviewed };
                runs = runs.map(run => (run.id === reviewed.id ? reviewed : run));
                await actionResponse(route, { run: reviewed, review });
                return;
            case 'resultSet.rows.read': {
                resultSetInputs.push(body.input ?? {});
                const filters = (body.input?.filters as Array<{ col: string; value: string }> | undefined) ?? [];
                const risk = filters.find(filter => filter.col === 'riskLevel')?.value;
                const rows = risk ? changes.filter(change => change.riskLevel === risk) : changes;
                await actionResponse(route, { rows, rowCount: rows.length, unfilteredRowCount: changes.length });
                return;
            }
            case 'resultSet.chart.read':
                resultSetInputs.push(body.input ?? {});
                await actionResponse(route, {
                    data: [
                        { xLabel: 'column', high: 0, low: 1 },
                        { xLabel: 'constraint', high: 1, low: 0 },
                    ],
                    series: [
                        { key: 'high', label: 'High' },
                        { key: 'low', label: 'Low' },
                    ],
                });
                return;
            case 'resultSet.export.create':
                await actionResponse(route, { downloadUrl: '/api/result-set-exports/schema-compare-e2e' });
                return;
            default:
                await route.continue();
        }
    });
    await page.route('**/api/result-set-exports/schema-compare-e2e', route =>
        route.fulfill({
            status: 200,
            headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="schema-diff.csv"' },
            body: 'objectPath,riskLevel\npublic.orders.orders_pkey,high\n',
        }),
    );

    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0]!;

    const removedRoute = await page.request.get(`/${organization}/compare`);
    expect(removedRoute.status()).toBe(404);

    await page.goto(`/${organization}/comparisons`);
    await expect(page.getByRole('heading', { name: 'Database Comparison', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /Production vs Staging/ })).toBeVisible();
    await page.getByText('Production', { exact: true }).hover();
    await expect(page.getByText('localhost:5432', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Production vs Staging: Edit / Delete' }).click();
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Delete comparison?' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('link', { name: 'New Comparison' }).first().click();

    await page.getByLabel('Name').fill('Production vs Staging');
    await page.getByTestId('source-connection').click();
    await page.getByRole('option', { name: /Production/ }).click();
    await page.getByTestId('target-connection').click();
    await expect(page.getByRole('option', { name: /MySQL QA/ })).toHaveCount(0);
    await page.getByRole('option', { name: /Staging/ }).click();
    await page.getByTestId('save-comparison').click();
    await page.waitForURL(new RegExp(`/${organization}/comparisons/cmp_new$`));
    const createOrganizationId = actionOrganizations.find(request => request.actionId === 'comparison.create')?.organizationId;
    expect(createOrganizationId).toBeTruthy();
    expect(createOrganizationId).not.toBe(organization);
    expect(actionOrganizations.some(request => request.actionId === 'connection.list' && request.organizationId === createOrganizationId)).toBe(true);

    const retry = page.getByRole('button', { name: 'Retry' });
    await expect(retry).toBeVisible();
    await expect(page.getByTestId('ai-setup-notice')).toHaveCount(0);
    await retry.click();
    await expect(page.getByTestId('ai-setup-notice')).toContainText('Set up an AI model');
    await expect(page.getByText('WORK_MODEL_UNAVAILABLE')).toHaveCount(0);
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText(/primary-key removal is unsafe/i)).toBeVisible();
    await expect(page.getByTestId('ai-setup-notice')).toHaveCount(0);
    await expect(page.getByText('public.users.email', { exact: true })).toBeVisible();

    await page.getByRole('link', { name: /2026/ }).first().click();
    await page.waitForURL(new RegExp(`/comparisons/cmp_new/runs/cmprun_1`));
    await expect(page.getByRole('heading', { name: 'Comparison Run' })).toBeVisible();
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.getByRole('cell', { name: 'public.orders.orders_pkey', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Chart' }).click();
    await expect(page.locator('.recharts-wrapper')).toBeVisible();
    expect(resultSetInputs.some(input => input.groupKey === 'riskLevel')).toBe(true);

    await page.getByRole('link', { name: 'Production vs Staging' }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    await expect(page.getByRole('link', { name: /Configuration v1 · 0 changes No changes/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Configuration v1/ })).toHaveCount(2);

    await page.getByRole('link', { name: 'Edit' }).click();
    await page.getByLabel('Name').fill('Production vs Pre-production');
    await page.getByTestId('save-comparison').click();
    await expect.poll(() => updateCalled).toBe(true);

    const wasDark = await page.locator('html').evaluate(element => element.classList.contains('dark'));
    await page.emulateMedia({ colorScheme: wasDark ? 'light' : 'dark' });
    await expect.poll(() => page.locator('html').evaluate(element => element.classList.contains('dark'))).toBe(!wasDark);
    await expectAppHealthy(appErrors);
});

test('failed first Run preserves the saved Comparison and exposes retry', async ({ page, appErrors }) => {
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0]!;
    const failedRun = comparisonRun('cmprun_failed', 'cmp_failed', {
        status: 'failed',
        aiReviewStatus: 'not_needed',
        failureMessage: 'Connection refused',
    });
    const failedComparison = comparisonRecord('cmp_failed', failedRun);

    await page.route('**/api/actions/execute', async route => {
        const body = route.request().postDataJSON() as { actionId: string };
        if (body.actionId === 'comparison.get') {
            await actionResponse(route, failedComparison);
            return;
        }
        if (body.actionId === 'comparison.run.list') {
            await actionResponse(route, { rows: [failedRun], total: 1 });
            return;
        }
        await route.continue();
    });

    await page.goto(`/${organization}/comparisons/cmp_failed`);
    await expect(page.getByText('Connection refused')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run now' })).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Production vs Staging' })).toBeVisible();
    await expectAppHealthy(appErrors);
});
