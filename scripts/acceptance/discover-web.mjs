// Used by app-web-smoke.mjs --discover. The catalog is re-signed for the temporary
// HTTPS origin only after verifying the supplied release signature and package.
import assert from 'node:assert/strict';
import { createHash, randomUUID, verify } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { expect } from '@playwright/test';

export async function release(directory, arch) {
    const keyPath = process.env.DORY_DISCOVER_TEST_PUBLIC_KEY;
    assert.ok(keyPath, 'Set DORY_DISCOVER_TEST_PUBLIC_KEY to the public key file for both signed Discover releases');
    const catalog = join(directory, 'catalog.json');
    const bytes = await readFile(catalog);
    const signature = Buffer.from(await readFile(catalog + '.sig', 'utf8'), 'base64');
    assert.ok(verify(null, bytes, await readFile(keyPath), signature), 'Invalid release signature');
    const entry = JSON.parse(bytes).apps.find(item => item.id === 'dory.discover' && item.platform === 'linux' && item.arch === arch);
    assert.equal(entry?.hostApi, 2);
    assert.equal(entry.target.kind, 'connection');
    assert.deepEqual([...entry.target.drivers].sort(), ['clickhouse', 'doris', 'duckdb', 'starrocks']);
    const asset = await readFile(join(directory, basename(new URL(entry.url).pathname)));
    assert.equal(createHash('sha256').update(asset).digest('hex'), entry.sha256);
    return entry;
}

export async function createLogs(datasets) {
    await mkdir(datasets);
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
    assert.equal(session.canEditViews, true);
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
    assert.equal(readerSession.canEditViews, false);
    const read = (method, params, status) => call(reader, readerSession.sessionId, method, params, status);
    assert.equal((await read('listViews'))[0].id, view.id);
    assert.deepEqual(await read('getViewState', { viewId: view.id }), {});
    await read('listTables', namespace, 403);
    await read('removeView', { id: view.id, version: view.version }, 403);
    assert.equal((await read('query', { ...filter, limit: 100 })).rows.length, 60);
    console.log('Discover verified read-only membership, private state and shared log views');

    const path = '/' + org.slug + '/' + id + '/apps/' + appId + '/discover';
    await page.goto('/' + org.slug + '/' + id + '/explorer');
    await page
        .locator('a[href="' + path + '"]')
        .first()
        .click();
    const frame = page.frameLocator('iframe[title="Discover"]');
    await expect(frame.locator('.log')).toHaveCount(100, { timeout: 30000 });
    const search = frame.getByPlaceholder('Search log messages…');
    await search.fill('timeout');
    await search.press('Enter');
    await expect(frame.locator('.log')).toHaveCount(60);
    await frame.locator('.log').first().click();
    await expect(frame.getByRole('button', { name: 'Same trace' })).toBeVisible();
    // Merely opening Explorer and pinging the connection must not revoke another live tab.
    await expect.poll(async () => (await rpc('getViewState', { viewId: view.id })).keyword).toBe('timeout');
    await page.reload();
    await expect(search).toHaveValue('timeout', { timeout: 20000 });
    console.log('Discover sandbox rendered and restored a real DuckDB search');

    await page.goto('/' + org.slug + '/apps');
    const previous = await open(reader, id);
    assert.equal((await call(reader, previous.sessionId, 'listViews'))[0].id, view.id);
    const version = await publishUpdate();
    assert.ok((await request('/catalog', 'catalog')).some(app => app.id === appId && app.version === version));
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
    const restored = async () => {
        await page.goto(path);
        await expect(search).toHaveValue('timeout', { timeout: 30000 });
        await expect(frame.locator('.log')).toHaveCount(60);
    };
    await restored();
    console.log('Discover update revoked old sessions and preserved view IDs and search state');

    await page.goto('/' + org.slug + '/apps');
    await card.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Restore previous version · v' + session.manifest.version }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore previous version', exact: true }).click();
    await expect.poll(installedVersion, { timeout: 90000 }).toBe(session.manifest.version);
    await call(request, fresh.sessionId, 'listViews', {}, 409);
    await restored();
    console.log('Discover rollback restored the previous sandbox with the same filters and records');
}
