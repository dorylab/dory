import { exerciseWorkbench } from './databend-workbench.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';

// Executed by app-web-smoke.mjs after Chromium verifies the signed staged app.
export async function exercise({ page, owner, member, request, apps, auth, origin, appId }) {
    const { context, org } = owner;
    const endpoint = process.env.DORY_TEST_DATABEND_ENDPOINT;
    const password = process.env.DORY_TEST_DATABEND_PASSWORD;
    const username = process.env.DORY_TEST_DATABEND_USER;
    assert.ok(endpoint && username && password !== undefined, 'Set DORY_TEST_DATABEND_ENDPOINT, DORY_TEST_DATABEND_USER and DORY_TEST_DATABEND_PASSWORD');
    // API v2 credentials are assigned by the platform admin, never sent to the team form.
    const label = 'Databend test instance';
    await request('/directories', 'assignRemote', { appId, label, organizationId: org.id, version: 0, remote: { endpoint, username, password, database: 'default' } });
    await page.goto('/' + org.slug + '/connections');
    await page.getByTestId('add-connection').click();
    const form = page.getByTestId('connection-dialog');
    await form.getByLabel('Type').click();
    await page.getByRole('option', { name: 'Databend' }).click();
    await form.getByPlaceholder('Give your data source a friendly name').fill('Databend acceptance');
    await form.locator('#app-directory-label').click();
    await page.getByRole('option', { name: label, exact: true }).click();
    await form.getByTestId('test-connection').click();
    await expect(form.getByRole('status')).toContainText('Data source test succeeded', { timeout: 60000 });
    await form.getByTestId('save-connection').click();
    await page.waitForURL(url => url.pathname.endsWith('/apps/overview'), { timeout: 90000, waitUntil: 'commit' });
    const frame = page.frameLocator('iframe[title="Databend Studio"]');
    await expect(frame.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await expect(frame.getByRole('button', { name: /Time Travel/ })).toBeVisible();
    if (process.env.DORY_TEST_STUDIO_WRITES === '1') await exerciseWorkbench(page);
    const { connections } = await request('', 'list');
    const record = connections.find(item => item.appId === appId && item.name === 'Databend acceptance');
    assert.ok(record?.id);
    assert.ok(!JSON.stringify(record).includes(password));
    const { id } = record;
    await apps(member, member.org.id)('/sessions', 'open', { id }, 409);
    const writer = await request('/sessions', 'open', { id, viewId: 'dory.sql-console' });
    const ui = await request('/sessions', 'open', { id, viewId: 'overview' });
    const call = (client, session, method, params, status) =>
        client('/sessions', 'call', { sessionId: session.sessionId, requestId: randomUUID(), call: { method, params } }, status);
    const sql = (text, database) => call(request, writer, 'executeSql', { sql: text, database });
    await call(request, ui, 'executeSql', { sql: 'SELECT 1' }, 403);
    const db = 'dory_web_' + randomUUID().replaceAll('-', '');
    await sql('CREATE DATABASE ' + db);
    try {
        await sql('CREATE TABLE events (id INT)', db);
        await sql('INSERT INTO events VALUES (42)', db);
        assert.equal(String((await sql('SELECT id FROM events', db)).rows[0][0]), '42');
        assert.ok((await call(request, ui, 'listTables', { database: db })).includes('events'));
        const invitation = await auth(context, 'organization/invite-member', { organizationId: org.id, email: member.email, role: 'member' });
        await auth(member.context, 'organization/accept-invitation', { invitationId: invitation.id });
        await auth(member.context, 'organization/set-active', { organizationId: org.id });
        const scoped = apps(member, org.id);
        const open = { id, viewId: 'dory.sql-console' };
        await scoped('/sessions', 'open', open, 403);
        const grant = async policy => {
            const response = await context.request.post('/api/organization/source-access?organizationId=' + org.id, {
                headers: { origin },
                data: { action: 'policy', role: 'member', policy },
            });
            assert.equal(response.status(), 200);
        };
        await grant({ mode: 'rules', rules: [{ level: 'read', connectionIds: [id], environments: [], tagIds: [] }] });
        const limited = await scoped('/sessions', 'open', open);
        assert.ok(limited.capabilities.includes('sql.execute') && !limited.capabilities.includes('sql.write'));
        assert.equal(String((await call(scoped, limited, 'executeSql', { sql: 'SELECT id FROM events', database: db })).rows[0][0]), '42');
        await call(scoped, limited, 'executeSql', { sql: 'DELETE FROM events', database: db }, 400);
        const history = await scoped('/sessions', 'open', { id, viewId: 'time-travel' });
        const [snapshot] = await call(scoped, history, 'invoke', { method: 'sqlRead_snapshots', args: { database: db, table: 'events', offset: 0 } });
        await call(scoped, history, 'invoke', { method: 'sqlWrite_restore', args: { database: db, table: 'events', snapshot: snapshot.id, name: 'forbidden' } }, 403);
        await grant({ mode: 'none' });
        await call(scoped, limited, 'listTables', { database: db }, 403);
        await frame.getByRole('button', { name: /SQL Console/ }).click();
        await page.waitForURL(url => url.pathname.endsWith('/sql-console'), { waitUntil: 'commit' });
        await page.locator('.monaco-editor .view-lines').first().click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText("SELECT 'databend-ui-pass' AS verified");
        await page.getByTestId('run-query').click();
        await expect(page.getByTestId('vtable-surface').getByText('databend-ui-pass', { exact: true })).toBeVisible({ timeout: 60000 });
        await page.goto('/' + org.slug + '/' + id + '/explorer?database=' + db + '&table=events&tab=data');
        await expect(page.getByRole('link', { name: 'events', exact: true }).first()).toBeVisible({ timeout: 60000 });
        await expect(page.getByTestId('table-browser-layout').getByTestId('vtable-surface').getByText('42', { exact: true }).first()).toBeVisible({ timeout: 60000 });
        console.log('Databend connection, native console, Explorer, DDL, data and live role revocation passed in Web');
    } finally {
        await sql('DROP DATABASE IF EXISTS ' + db);
    }
}
