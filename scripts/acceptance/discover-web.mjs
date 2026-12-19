// Used by app-web-smoke.mjs when passed a Discover checkout. The harness verifies the
// candidate archive digest, then signs a disposable catalog for its HTTPS origin.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';

export async function createLogs(datasets) {
    await mkdir(datasets, { recursive: true });
    const db = await DuckDBInstance.create(join(datasets, 'observability.duckdb'));
    try {
        const conn = await db.connect();
        try {
            await conn.run('CREATE SCHEMA otel');
            await conn.run(`
                CREATE TABLE otel.logs AS
                SELECT
                    i::INTEGER AS id,
                    (now() AT TIME ZONE 'UTC') - (i + 20) * INTERVAL '1 second' AS "timestamp",
                    IF(i % 4 = 0, 'ERROR', 'INFO') AS severity_text,
                    IF(i % 4 = 0, 'timeout', 'request accepted') || ' ' || i AS body,
                    IF(i % 2 = 0, 'api', 'web') AS service_name,
                    'trace-' || floor(i/5) AS trace_id,
                    json_object('http.route', '/logs', 'nested', json_object('id', i)) AS attributes
                FROM range(240) t(i)
            `);
        } finally {
            conn.closeSync();
        }
    } finally {
        db.closeSync();
    }
}

export async function exercise({ appId, page, owner, member, request, apps, auth, origin, card, publishUpdate }) {
    const { context, org } = owner;
    await expect(card.getByRole('button', { name: 'New Connection' })).toHaveCount(0);
    const create = async (connection, identities = []) => {
        const response = await context.request.post('/api/actions/execute', {
            headers: { origin },
            data: { actionId: 'connection.create', organizationId: org.id, input: { payload: { connection, identities, ssh: null } } },
        });
        const body = await response.json();
        assert.ok(body.ok, 'Connection creation failed ' + JSON.stringify(body.error));
        return body.data.connection.id;
    };
    const extension = (client, action, args, status) => client('/extensions', action, args, status);
    const open = (client, connectionId, status) => extension(client, 'open', { connectionId, appId, viewId: 'discover' }, status);
    const call = (client, sessionId, method, params = {}, status) => extension(client, 'call', { sessionId, requestId: randomUUID(), call: { method, params } }, status);
    const mysql = await create({ type: 'mysql', name: 'Plain MySQL', host: 'example.invalid', port: 9030 }, [{ name: 'Default', username: 'reader', isDefault: true }]);
    await open(request, mysql, 400);
    const id = await create({
        type: 'duckdb',
        name: 'Observability',
        host: null,
        port: null,
        path: '/mnt/dory-datasets/observability.duckdb',
        options: JSON.stringify({ instanceOptions: { access_mode: 'READ_ONLY' } }),
    });
    const session = await open(request, id);
    assert.equal(session.connection.driverId, 'duckdb');
    assert.deepEqual([...session.capabilities].sort(), [...session.manifest.permissions].sort());
    assert.deepEqual(session.methods, []);
    assert.ok(!JSON.stringify(session).includes('/mnt/'));
    const rpc = (method, params, status) => call(request, session.sessionId, method, params, status);
    const namespace = (await rpc('listDatabases')).find(row => row.schema === 'otel');
    assert.ok(namespace);
    assert.ok((await rpc('listTables', namespace)).includes('logs'));
    const source = { ...namespace, table: 'logs' };
    assert.ok((await rpc('describeTable', source)).some(field => field.name === 'timestamp'));
    assert.ok((await rpc('preview', source)).length > 0);
    const view = await rpc('createView', {
        name: 'Production Logs',
        config: {
            source,
            timeField: 'timestamp',
            timeUnit: 'native',
            message: 'body',
            severity: 'severity_text',
            service: 'service_name',
            uniqueId: 'id',
            attributes: ['attributes'],
            traceId: 'trace_id',
        },
    });
    const to = Date.now() + 60000;
    const range = { viewId: view.id, from: to - 3600000, to };
    const ids = [];
    let cursor;
    do {
        const data = await rpc('query', { ...range, limit: 100, cursor });
        ids.push(...data.rows.map(row => Number(row.id)));
        assert.ok(ids.length <= 240);
        cursor = data.nextCursor;
    } while (cursor);
    assert.deepEqual(
        ids,
        Array.from({ length: 240 }, (_, i) => i),
    );
    const filter = { ...range, keyword: 'timeout' };
    const histogram = await rpc('aggregate', { ...filter, kind: 'histogram' });
    assert.equal(
        histogram.buckets.reduce((n, bucket) => n + bucket.count, 0),
        60,
    );
    const top = await rpc('aggregate', { ...range, kind: 'top', field: ['attributes', 'http.route'] });
    assert.deepEqual(top.values, [{ value: '/logs', count: 240 }]);
    await rpc('query', { ...range, sql: 'SELECT 1' }, 400);
    await rpc('invoke', { method: 'listVersions', args: {} }, 400);
    assert.match(await rpc('openSqlConsole', filter), /SELECT/);
    await rpc('saveViewState', { viewId: view.id, state: { source: 'private' } });
    const outside = apps(member, member.org.id);
    await open(outside, id, 403);
    await open(apps({ context: member.context, user: owner.user }, org.id), id, 403);
    await call(outside, session.sessionId, 'listViews', {}, 409);
    console.log('Discover verified 240 DuckDB events, pagination, histogram, attribute counts, MySQL exclusion and cross-organization denial');

    const invitation = await auth(context, 'organization/invite-member', { organizationId: org.id, email: member.email, role: 'member' });
    await auth(member.context, 'organization/accept-invitation', { invitationId: invitation.id });
    await auth(member.context, 'organization/set-active', { organizationId: org.id });
    const reader = apps(member, org.id);
    await open(reader, id, 403);
    const access = await context.request.post('/api/organization/source-access?organizationId=' + encodeURIComponent(org.id), {
        headers: { origin },
        data: { action: 'policy', role: 'member', policy: { mode: 'rules', rules: [{ level: 'read', connectionIds: [id], tagIds: [], environments: [] }] } },
    });
    assert.equal(access.status(), 200);
    const readerSession = await open(reader, id);
    assert.ok(!readerSession.capabilities.includes('views.manage'));
    for (const required of ['schema.read', 'data.read', 'data.aggregate']) assert.ok(readerSession.capabilities.includes(required));
    const read = (method, params, status) => call(reader, readerSession.sessionId, method, params, status);
    assert.equal((await read('listViews'))[0].id, view.id);
    assert.deepEqual(await read('getViewState', { viewId: view.id }), {});
    await read('listTables', namespace, 403);
    await read('preview', source, 403);
    await read('removeView', { id: view.id, version: view.version }, 403);
    assert.equal((await read('query', { ...filter, limit: 100 })).rows.length, 60);
    console.log('Discover verified read-only membership, private state and shared log views');

    const path = '/' + org.slug + '/' + id + '/apps/' + appId + '/discover';
    await page.reload();
    const heading = card.getByTestId('app-details-' + appId);
    await expect(heading).toHaveText(session.manifest.name);
    const openButton = card.getByRole('button', { name: 'Open', exact: true });
    if (process.env.DORY_WEB_TEST_LEGACY_CARD === '1') {
        await openButton.click();
    } else {
        await expect(card).toHaveAttribute('data-installed', 'true');
        await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
        await expect(card).not.toContainText('Connection App');
        await expect(openButton).toHaveCount(0);
        await heading.click();
        await page.getByTestId('app-detail').getByRole('button', { name: 'Open', exact: true }).click();
    }
    const selector = page.getByRole('dialog', { name: 'Open ' + session.manifest.name, exact: true });
    await selector.getByRole('combobox', { name: 'Connection' }).click();
    await expect(page.getByRole('option', { name: /Plain MySQL|Product gallery/ })).toHaveCount(0);
    await page.getByRole('option', { name: /Observability/ }).click();
    await selector.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForURL(url => url.pathname === path);
    const connectionLink = page.locator('a[href="' + path + '"]').first();
    await expect(connectionLink).toBeVisible();
    await expect(connectionLink).toHaveText(session.manifest.name);
    const workspace = name => page.frameLocator('iframe[title=' + JSON.stringify(name) + ']');
    const frame = workspace(session.manifest.name);
    await expect(frame.locator('.log')).toHaveCount(100, { timeout: 30000 });
    const search = frame.getByPlaceholder('Search log messages…');
    await search.fill('timeout');
    await search.press('Enter');
    await expect(frame.locator('.log')).toHaveCount(60, { timeout: 30000 });
    await frame.getByRole('button', { name: 'Add filter', exact: true }).click();
    await frame.getByRole('combobox', { name: 'Field', exact: true }).click();
    await frame.getByRole('option', { name: 'severity_text', exact: true }).click();
    await frame.getByLabel('Value', { exact: true }).fill('ERROR');
    await frame.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(frame.locator('.chip')).toContainText('ERROR');
    await frame.getByRole('button', { name: 'Newest first', exact: true }).click();
    await expect(frame.locator('.log').first()).toContainText('timeout 236');
    await frame.locator('.log .line').first().click();
    await expect(frame.getByRole('button', { name: 'Same trace' })).toBeVisible();
    const body = frame.locator('.property').filter({ has: frame.getByText('body', { exact: true }) });
    await body.getByRole('button', { name: 'Add column', exact: true }).click();
    // Merely opening Explorer and pinging the connection must not revoke another live tab.
    const preferences = {
        keyword: 'timeout',
        history: ['timeout'],
        filters: [{ field: ['severity_text'], op: 'eq', value: 'ERROR' }],
        columns: [['body']],
        order: 'asc',
    };
    await expect.poll(() => rpc('getViewState', { viewId: view.id }), { timeout: 30000 }).toMatchObject(preferences);
    await page.reload();
    await expect(search).toHaveValue('timeout', { timeout: 20000 });
    await expect(frame.locator('.records-table tbody tr')).toHaveCount(60, { timeout: 30000 });
    console.log('Discover sandbox rendered and restored a real DuckDB search');

    await page.goto('/' + org.slug + '/apps');
    const previous = await open(reader, id);
    assert.equal((await call(reader, previous.sessionId, 'listViews'))[0].id, view.id);
    const { version, name } = await publishUpdate();
    assert.ok((await request('/catalog', 'catalog')).some(app => app.id === appId && app.version === version && app.name === name));
    await page.reload();
    await card.getByRole('button', { name: 'Update · v' + version }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Update', exact: true }).click();
    const installedVersion = async () => {
        const snapshot = await request('', 'list');
        if (snapshot.failures?.[appId]) throw new Error(snapshot.failures[appId]);
        return snapshot.installed.find(app => app.manifest.id === appId)?.manifest.version;
    };
    await expect.poll(installedVersion, { timeout: 90000 }).toBe(version);
    await call(reader, previous.sessionId, 'listViews', {}, 409);
    const fresh = await open(request, id);
    assert.equal((await call(request, fresh.sessionId, 'listViews'))[0].id, view.id);
    const restored = async (active, expected, state) => {
        assert.equal(active.manifest.name, expected.name);
        assert.equal(active.manifest.version, expected.version);
        await expect(heading).toHaveText(expected.name, { timeout: 30000 });
        const current = workspace(expected.name);
        await page.goto(path);
        await expect(connectionLink).toHaveText(expected.name, { timeout: 30000 });
        await expect(current.getByPlaceholder('Search log messages…')).toHaveValue('timeout', { timeout: 30000 });
        await expect(current.locator('h1')).toHaveText(expected.name);
        await expect(current.locator('.records-table tbody tr')).toHaveCount(60, { timeout: 30000 });
        await expect(current.locator('.chip')).toContainText('ERROR');
        await expect(current.locator('.records-table td').first()).toContainText(state.order === 'asc' ? 'timeout 236' : 'timeout 0');
        expect(await call(request, active.sessionId, 'getViewState', { viewId: view.id })).toMatchObject(state);
    };
    await restored(fresh, { name, version }, preferences);
    console.log(name, version, 'update revoked old sessions and preserved view IDs, filters, columns, order and search history');

    // Make the new app write its preferences before checking the old version can still read them.
    await workspace(name).getByRole('button', { name: 'Oldest first', exact: true }).click();
    const changed = { ...preferences, order: 'desc' };
    await expect.poll(() => call(request, fresh.sessionId, 'getViewState', { viewId: view.id }), { timeout: 30000 }).toMatchObject(changed);

    await page.goto('/' + org.slug + '/apps');
    await card.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Restore previous version · v' + session.manifest.version }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore previous version', exact: true }).click();
    await expect.poll(installedVersion, { timeout: 90000 }).toBe(session.manifest.version);
    await call(request, fresh.sessionId, 'listViews', {}, 409);
    await restored(await open(request, id), session.manifest, changed);
    console.log(session.manifest.name, session.manifest.version, 'rollback restored the previous sandbox with the same filters and records');
}
