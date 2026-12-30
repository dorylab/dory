import { dismissFirstVisitAlbum } from './helpers/navigation';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });

test('organization role, invitations, transfer and revocation use live permissions', async ({ page, browser, baseURL }) => {
    test.setTimeout(180_000);
    const id = randomUUID().slice(0, 8);
    const signup = (name: string) => ({ email: name.toLowerCase() + '-' + id + '@example.test', password: 'Example-password-12345', name });
    const owner = signup('Owner');
    const guest = signup('Analyst');
    const origin = new URL(baseURL!).origin;
    await page.context().setExtraHTTPHeaders({ origin });
    const invited = await browser.newContext({ extraHTTPHeaders: { origin }, baseURL, storageState: { cookies: [], origins: [] } });
    const directory = await mkdtemp(path.join(tmpdir(), 'dory-rbac-sql-'));
    try {
        for (const [request, account] of [
            [page.request, owner],
            [invited.request, guest],
        ] as const) {
            const response = await request.post('/api/auth/sign-up/email', { data: account });
            expect(response.status(), await response.text()).toBe(200);
        }
        const orgs = await page.request.get('/api/auth/organization/list');
        const [org] = await orgs.json();
        const command = (operation: string, data: Record<string, unknown>) =>
            page.request.post('/api/auth/organization/' + operation, { headers: { origin }, data: { organizationId: org.id, ...data } });
        const active = await command('set-active', {});
        expect(active.status(), await active.text()).toBe(200);
        const ticket = (await (await page.request.get('/api/organization/access', { headers: { 'x-dory-request-access-ticket': '1' } })).json()).data.ticket;
        const file = path.join(directory, 'rbac.sqlite');
        const fixture = new Database(file);
        fixture.exec('CREATE TABLE sample(value integer); INSERT INTO sample VALUES(42)');
        fixture.close();
        const create = await page.request.post('/api/actions/execute', {
            data: {
                organizationId: org.id,
                actionId: 'connection.create',
                input: { payload: { connection: { name: 'RBAC fixture', type: 'sqlite', engine: 'sqlite', database: 'main', path: file } } },
            },
        });
        expect(create.status(), await create.text()).toBe(200);
        const connectionId = (await create.json()).data.connection.id;
        const tokenResponse = await page.request.post('/api/mcp/tokens', { data: { name: 'RBAC validation', scopes: ['read'] } });
        expect(tokenResponse.status(), await tokenResponse.text()).toBe(201);
        const bearer = (await tokenResponse.json()).data.token;
        const listTools = () =>
            page.request.post('/api/mcp', {
                headers: { authorization: 'Bearer ' + bearer, accept: 'application/json, text/event-stream' },
                data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
            });
        const before = await listTools();
        expect(before.status(), await before.text()).toBe(200);
        expect(typeof ticket).toBe('string');
        expect((await command('leave', {})).status()).toBe(403);
        await page.goto('/' + org.slug + '/settings/roles');
        await dismissFirstVisitAlbum(page);
        const key = 'analyst-' + id;
        const newRole = page.getByRole('button', { name: 'New role' });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        const roleName = (name: string) => page.getByRole('table').getByRole('button', { name, exact: true });
        const roleMenu = (name: string) => page.getByRole('button', { name: 'Manage · ' + name, exact: true });
        await roleName('Owner').click();
        await expect(page.getByRole('dialog').getByText('Read and write SQL', { exact: true })).toBeVisible();
        await expect(page.getByRole('dialog').getByRole('combobox')).toHaveCount(0);
        await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
        await expect(roleName('Owner')).toBeFocused();
        await expect(roleMenu('Member')).toHaveCount(0);
        await newRole.click();
        await page.getByRole('textbox', { name: 'Role identifier' }).fill(key);
        await page.getByRole('combobox', { name: 'SQL console' }).click();
        await page.getByRole('option', { name: 'Read-only queries' }).click();
        await page.getByRole('switch', { name: 'Export data' }).click();
        await page.getByRole('button', { name: 'Save role' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await roleName(key).click();
        const roleDialog = page.getByRole('dialog', { name: key, exact: true });
        await expect(roleDialog.getByText('Read-only queries', { exact: true })).toBeVisible();
        await expect(roleDialog.getByRole('combobox')).toHaveCount(0);
        await expect(roleDialog.getByRole('switch')).toHaveCount(0);
        await expect(roleDialog.getByRole('button', { name: 'Save role' })).toHaveCount(0);
        await roleDialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(roleName(key)).toBeFocused();
        await roleMenu(key).click();
        await expect(page.getByRole('menuitem')).toHaveCount(2);
        await expect(page.getByRole('menuitem', { name: 'Delete role' })).toBeEnabled();
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
        await expect(roleDialog.getByRole('combobox', { name: 'SQL console' })).toHaveText('Read-only queries');
        await roleDialog.getByRole('combobox', { name: 'Data sources' }).click();
        await page.getByRole('option', { name: 'Browse tables and data' }).click();
        const scopeButton = roleDialog.getByRole('button', { name: 'Data source scope' });
        await expect(scopeButton).toContainText('No grants');
        await scopeButton.click();
        const scopeDialog = page.getByRole('dialog', { name: 'Data source access' });
        await scopeDialog.getByRole('button', { name: 'Add grant' }).click();
        await scopeDialog.getByRole('checkbox', { name: 'RBAC fixture' }).check();
        await scopeDialog.getByRole('button', { name: 'Add (1)' }).click();
        await scopeDialog.getByRole('button', { name: 'Apply' }).click();
        await expect(scopeButton).toContainText('RBAC fixture');
        await roleDialog.getByRole('button', { name: 'Save role' }).click();
        await expect(roleDialog).toHaveCount(0);
        await roleName(key).click();
        await expect(roleDialog).toContainText('RBAC fixture');
        await expect(roleDialog.getByRole('button', { name: 'Data source scope' })).toHaveCount(0);
        await roleDialog.getByRole('button', { name: 'Close', exact: true }).click();
        for (const role of ['member', 'viewer', 'dataAnalyst']) {
            const setScope = await page.request.post('/api/organization/source-access?organizationId=' + org.id, {
                data: {
                    action: 'policy',
                    role,
                    policy: { mode: 'rules', rules: [{ level: role === 'member' ? 'write' : 'read', connectionIds: [connectionId], tagIds: [], environments: [] }] },
                },
            });
            expect(setScope.status(), await setScope.text()).toBe(200);
        }

        await page.goto('/' + org.slug + '/settings/members');
        const allMembers = page.getByRole('tab', { name: 'All Members' });
        const invitationsTab = page.getByRole('tab', { name: 'Pending invitations' });
        await expect(allMembers).toHaveAttribute('aria-selected', 'true');
        await invitationsTab.click();
        await expect(page.getByRole('tabpanel', { name: 'Pending invitations' })).toContainText('No pending invitations');
        await expect(page.getByRole('searchbox', { name: 'Search by name or email' })).toHaveCount(0);
        await allMembers.click();
        await page.getByRole('button', { name: 'Add Member' }).click();
        const inviteDialog = page.getByRole('dialog', { name: 'Add Member' });
        await inviteDialog.getByRole('textbox', { name: 'Email address' }).fill(guest.email);
        await inviteDialog.getByRole('combobox', { name: 'Role', exact: true }).click();
        await page.getByRole('option', { name: key, exact: true }).click();
        await inviteDialog.getByRole('button', { name: 'Invite member' }).click();
        await expect(inviteDialog).toHaveCount(0);
        await expect(invitationsTab).toHaveAttribute('aria-selected', 'true');
        await allMembers.click();
        await expect(page.getByRole('button', { name: 'Resend' })).toHaveCount(0);
        await page.goto('/' + org.slug + '/settings/invitations');
        await expect(invitationsTab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('button', { name: 'Resend' })).toBeVisible();
        const invitations = await (await page.request.get('/api/auth/organization/list-invitations', { params: { organizationId: org.id } })).json();
        let invitationId = invitations.find((i: { email: string }) => i.email === guest.email).id;
        expect((await command('delete-role', { roleName: key })).ok()).toBe(false);
        expect((await command('invite-member', { email: guest.email, role: key, resend: true })).ok()).toBe(true);
        const revoked = await command('invite-member', { email: 'revoked-' + id + '@example.test', role: 'viewer' });
        expect(revoked.ok()).toBe(true);
        expect((await command('cancel-invitation', { invitationId: (await revoked.json()).id })).ok()).toBe(true);
        if (process.env.RBAC_TEST_POSTGRES_URL) {
            const db = new Client({ connectionString: process.env.RBAC_TEST_POSTGRES_URL });
            await db.connect();
            try {
                const expired = await db.query("UPDATE invitation SET expires_at = now() - interval '1 minute' WHERE id = $1 AND organization_id = $2 AND email = $3", [
                    invitationId,
                    org.id,
                    guest.email,
                ]);
                expect(expired.rowCount).toBe(1);
            } finally {
                await db.end();
            }
            const refused = await invited.request.post('/api/auth/organization/accept-invitation', { data: { invitationId } });
            expect(refused.status(), await refused.text()).toBe(400);
            const renewed = await command('invite-member', { email: guest.email, role: key, resend: true });
            expect(renewed.status(), await renewed.text()).toBe(200);
            invitationId = (await renewed.json()).id;
        }
        const accept = await invited.request.post('/api/auth/organization/accept-invitation', { data: { invitationId } });
        expect(accept.status(), await accept.text()).toBe(200);
        const access = async () => (await (await invited.request.get('/api/organization/access', { params: { organizationId: org.id } })).json()).data.access;
        expect((await access()).permissions.sql).toEqual({ read: true, write: false });
        expect((await access()).permissions.exports.run).toBe(true);
        expect((await access()).permissions.report).toMatchObject({ shareInternal: false, sharePublic: false });
        const runReadonly = await invited.request.post('/api/actions/execute', {
            data: { organizationId: org.id, actionId: 'query.readOnlyExecute', input: { connectionId, sql: 'SELECT value FROM sample' } },
        });
        expect(runReadonly.status(), await runReadonly.text()).toBe(200);
        expect(await runReadonly.text()).toContain('42');
        const streamed = await invited.request.post('/api/sql-console/query/stream', {
            data: { organizationId: org.id, actionId: 'query.execute', input: { connectionId, sql: 'SELECT value FROM sample' } },
        });
        expect(streamed.status(), await streamed.text()).toBe(200);
        const entries = (await streamed.text())
            .trim()
            .split('\n')
            .map(line => JSON.parse(line));
        const resultSetId = entries.find(e => e.type === 'session-finished')?.payload.queryResultSets[0].resultSetId;
        expect(resultSetId).toBeTruthy();
        const exported = await invited.request.post('/api/actions/execute', {
            data: { organizationId: org.id, actionId: 'resultSet.export.create', input: { resultSetId, format: 'csv' } },
        });
        expect(exported.status(), await exported.text()).toBe(200);
        const downloadUrl = (await exported.json()).data.downloadUrl;
        const csv = await invited.request.get(downloadUrl);
        expect(csv.status(), await csv.text()).toBe(200);
        expect(await csv.text()).toContain('42');
        const scopeUrl = '/api/organization/source-access?organizationId=' + org.id;
        const savedScope = await (await page.request.get(scopeUrl, { params: { role: key } })).json();
        expect((await page.request.post(scopeUrl, { data: { action: 'policy', role: key, policy: { mode: 'none' } } })).ok()).toBe(true);
        expect((await access()).permissions.exports.run).toBe(true);
        expect((await invited.request.get(downloadUrl)).status()).toBe(403);
        expect(
            (
                await invited.request.post('/api/actions/execute', {
                    data: { organizationId: org.id, actionId: 'query.readOnlyExecute', input: { connectionId, sql: 'SELECT value FROM sample' } },
                })
            ).status(),
        ).toBe(403);
        expect((await page.request.post(scopeUrl, { data: { action: 'policy', role: key, policy: savedScope.policy } })).ok()).toBe(true);
        expect((await invited.request.get(downloadUrl)).status()).toBe(200);
        expect((await command('update-role', { roleName: key, data: { permission: { sql: ['read'] } } })).ok()).toBe(true);
        expect((await access()).permissions.exports.run).toBe(false);
        expect((await invited.request.get(downloadUrl)).status()).toBe(403);
        const denied = await invited.request.post('/api/actions/execute', { data: { actionId: 'query.execute', organizationId: org.id, input: { sql: 'select 1' } } });
        expect(denied.status()).toBe(403);
        const directoryResult = await (await page.request.get('/api/organization/members', { params: { organizationId: org.id, search: guest.email } })).json();
        const memberId = directoryResult.members[0].id;
        expect((await command('update-member-role', { memberId, role: 'member' })).ok()).toBe(true);
        const prodFile = path.join(directory, 'production.sqlite');
        const prodFixture = new Database(prodFile);
        prodFixture.exec('CREATE TABLE sample(value integer); INSERT INTO sample VALUES(11)');
        prodFixture.close();
        const prod = await page.request.post('/api/actions/execute', {
            data: {
                organizationId: org.id,
                actionId: 'connection.create',
                input: { payload: { connection: { name: 'Production fixture', type: 'sqlite', engine: 'sqlite', environment: 'prod', database: 'main', path: prodFile } } },
            },
        });
        expect(prod.status(), await prod.text()).toBe(200);
        const prodId = (await prod.json()).data.connection.id;
        const queryAsMember = (id: string, sql: string) =>
            invited.request.post('/api/actions/execute', {
                data: {
                    organizationId: org.id,
                    actionId: 'query.execute',
                    input: { connectionId: id, sql },
                },
            });
        expect((await queryAsMember(prodId, 'SELECT value FROM sample')).status()).toBe(403);
        const mixed = await page.request.post(scopeUrl, {
            data: {
                action: 'policy',
                role: 'member',
                policy: {
                    mode: 'rules',
                    rules: [
                        { level: 'write', connectionIds: [connectionId], environments: [], tagIds: [] },
                        { level: 'read', connectionIds: [], environments: ['prod'], tagIds: [] },
                    ],
                },
            },
        });
        expect(mixed.status(), await mixed.text()).toBe(200);
        const read = await queryAsMember(prodId, 'SELECT value FROM sample');
        expect(read.status(), await read.text()).toBe(200);
        // query.execute returns production guard failures on the individual statement.
        const blocked = await queryAsMember(prodId, 'UPDATE sample SET value = 12');
        expect((await blocked.json()).data.queryResultSets[0]).toMatchObject({ status: 'error', errorCode: 'ProductionWriteBlocked' });
        const checkProd = new Database(prodFile, { readonly: true });
        expect(checkProd.prepare('SELECT value FROM sample').pluck().get()).toBe(11);
        checkProd.close();
        const write = await queryAsMember(connectionId, 'UPDATE sample SET value = value + 2');
        expect(write.status(), await write.text()).toBe(200);
        const checkDev = new Database(file, { readonly: true });
        expect(checkDev.prepare('SELECT value FROM sample').pluck().get()).toBe(44);
        checkDev.close();
        const pages = async () => Promise.all(['/api/data-agent', '/api/work-documents'].map(async url => (await invited.request.get(url)).status()));
        expect((await command('update-member-role', { memberId, role: 'dataAnalyst' })).ok()).toBe(true);
        expect(await pages()).toEqual([200, 200]);
        const createReport = await invited.request.post('/api/actions/execute', {
            data: {
                organizationId: org.id,
                actionId: 'report.create',
                input: {
                    requestId: 'rbac-' + id,
                    title: 'Saved report',
                    body: 'Quarterly notes.',
                    visuals: [],
                    scope: { connectionIds: [] },
                },
            },
        });
        expect(createReport.status(), await createReport.text()).toBe(200);
        const reportUrl = '/api/work-documents/' + (await createReport.json()).data.document.id;
        const audiences = () => invited.request.patch(reportUrl + '/shares?snapshots=1', { data: {} });
        expect(await (await audiences()).json()).toMatchObject({ internal: true, public: false });
        expect((await command('update-member-role', { memberId, role: 'viewer' })).ok()).toBe(true);
        expect((await audiences()).status()).toBe(403);
        expect(await pages()).toEqual([403, 200]);
        expect((await invited.request.post('/api/chat/sessions', { data: { type: 'global' } })).status()).toBe(403);
        expect((await invited.request.post('/api/chat', { data: { messages: [] } })).status()).toBe(403);
        const teams = (await (await invited.request.get('/api/auth/organization/list')).json()) as Array<{ id: string; name: string; slug: string }>;
        const personal = teams.find(team => team.id !== org.id)!;
        expect((await invited.request.post('/api/auth/organization/set-active', { data: { organizationId: personal.id } })).ok()).toBe(true);
        expect((await invited.request.post('/api/chat', { headers: { 'x-dory-organization-id': org.id }, data: { messages: [] } })).status()).toBe(403);
        const workspacePage = await invited.newPage();
        const taskListOrganizations = new Set<string>();
        workspacePage.on('request', request => {
            if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/actions/execute') return;
            const body = request.postDataJSON();
            if (body.actionId === 'knowledge.listDocumentGenerationTasks') taskListOrganizations.add(body.organizationId);
        });
        await workspacePage.goto('/' + personal.slug + '/work');
        await dismissFirstVisitAlbum(workspacePage);
        const accountMenu = workspacePage.getByRole('button', { name: new RegExp(guest.name) });
        await expect(accountMenu).toContainText('Owner');
        await expect.poll(() => taskListOrganizations.has(personal.id)).toBe(true);
        await workspacePage.getByRole('button', { name: 'Teams', exact: true }).click();
        const target = workspacePage.getByRole('option', { name: org.name, exact: true });
        await expect(workspacePage.getByRole('option', { name: personal.name, exact: true })).toHaveAttribute('aria-current', 'true');
        await target.hover();
        await expect(workspacePage.getByText('Your role cannot browse data sources in this team.')).toBeVisible();
        expect((await (await invited.request.get('/api/auth/get-session')).json()).session.activeOrganizationId).toBe(personal.id);
        await workspacePage.keyboard.press('Escape');

        expect((await command('update-member-role', { memberId, role: 'dataAnalyst' })).ok()).toBe(true);
        await workspacePage.getByRole('button', { name: 'Teams', exact: true }).click();
        await target.hover();
        const previewSource = workspacePage.getByRole('region', { name: 'Data Sources' }).getByRole('button', { name: 'RBAC fixture' });
        await expect(previewSource).toBeVisible();
        await expect(previewSource).not.toHaveAttribute('aria-current');
        expect((await (await invited.request.get('/api/auth/get-session')).json()).session.activeOrganizationId).toBe(personal.id);
        await previewSource.click();
        await expect(workspacePage).toHaveURL(url => url.pathname === '/' + org.slug + '/' + connectionId + '/sql-console', { timeout: 60_000 });
        expect((await (await invited.request.get('/api/auth/get-session')).json()).session.activeOrganizationId).toBe(org.id);
        await workspacePage.getByRole('button', { name: 'Teams', exact: true }).click();
        await target.hover();
        await expect(previewSource).toHaveAttribute('aria-current', 'page');
        await expect(previewSource.locator('svg.lucide-check')).toBeVisible();
        await expect(previewSource).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await workspacePage.getByRole('option', { name: personal.name, exact: true }).click();
        await expect(workspacePage).toHaveURL('/' + personal.slug + '/connections', { timeout: 60_000 });
        taskListOrganizations.clear();
        expect((await command('update-member-role', { memberId, role: 'viewer' })).ok()).toBe(true);
        await workspacePage.getByRole('button', { name: 'Teams', exact: true }).click();
        await target.hover();
        await expect(workspacePage.getByText('Your role cannot browse data sources in this team.')).toBeVisible();
        expect((await (await invited.request.get('/api/auth/get-session')).json()).session.activeOrganizationId).toBe(personal.id);
        await target.click();
        await expect(workspacePage).toHaveURL(new URL('/' + org.slug + '/reports', origin).href);
        await expect(accountMenu).toContainText('Viewer');
        await workspacePage.goto('/' + org.slug + '/work');
        await expect(workspacePage.getByRole('link', { name: 'Go to workspace' })).toBeVisible();
        expect(taskListOrganizations.has(org.id)).toBe(false);
        await workspacePage.close();
        const savedReport = await invited.request.get(reportUrl);
        expect(savedReport.status()).toBe(200);
        expect(await savedReport.text()).toContain('Quarterly notes.');
        expect((await invited.request.get(reportUrl + '?export=1')).status()).toBe(403);
        expect((await invited.request.patch(reportUrl, { data: { action: 'archive', archived: true } })).status()).toBe(403);
        expect((await command('update-role', { roleName: key, data: { permission: { work: ['read'] } } })).ok()).toBe(true);
        expect((await command('update-member-role', { memberId, role: key })).ok()).toBe(true);
        expect(await pages()).toEqual([200, 403]);
        expect((await command('update-role', { roleName: key, data: { permission: { report: ['read'] } } })).ok()).toBe(true);
        expect(await pages()).toEqual([403, 200]);
        for (const internal of [false, true]) {
            for (const external of [false, true]) {
                const report = ['read', 'write', ...(internal ? ['shareInternal'] : []), ...(external ? ['sharePublic'] : [])];
                expect((await command('update-role', { roleName: key, data: { permission: { report } } })).ok()).toBe(true);
                expect(await (await audiences()).json()).toMatchObject({ internal, public: external, download: false });
            }
        }
        for (const role of ['owner', ['member', 'viewer']]) expect((await command('update-member-role', { memberId, role })).ok()).toBe(false);
        expect((await command('update-member-role', { memberId, role: 'admin' })).ok()).toBe(true);
        const selfEdit = await invited.request.post('/api/auth/organization/update-member-role', { data: { organizationId: org.id, memberId, role: 'member' } });
        expect(selfEdit.status()).toBe(403);
        const transfers = await Promise.all([1, 2].map(() => page.request.post('/api/organization/transfer', { headers: { origin }, data: { organizationId: org.id, memberId } })));
        expect(transfers.filter(r => r.ok())).toHaveLength(1);
        expect((await access()).role).toBe('owner');
        const orgsForGuest = await (await invited.request.get('/api/auth/organization/list')).json();
        const otherOrg = orgsForGuest.find((item: { id: string }) => item.id !== org.id);
        const otherRole = await invited.request.post('/api/auth/organization/create-role', { data: { organizationId: otherOrg.id, role: key, permission: { exports: ['run'] } } });
        expect(otherRole.status(), await otherRole.text()).toBe(200);
        const priorOwner = await (await invited.request.get('/api/organization/members', { params: { organizationId: org.id, search: owner.email } })).json();
        const remove = await invited.request.post('/api/auth/organization/remove-member', { data: { organizationId: org.id, memberIdOrEmail: priorOwner.members[0].id } });
        expect(remove.status(), await remove.text()).toBe(200);
        expect((await page.request.get('/api/organization/access', { params: { organizationId: org.id } })).status()).toBe(403);
        expect((await invited.request.get('/api/organization/access', { headers: { 'x-dory-access-ticket': ticket } })).status()).toBe(403);
        const after = await listTools();
        expect(after.status(), await after.text()).toBe(403);
        const rejoin = await invited.request.post('/api/auth/organization/invite-member', { data: { organizationId: org.id, email: owner.email, role: 'member' } });
        expect(rejoin.status(), await rejoin.text()).toBe(200);
        expect((await command('accept-invitation', { invitationId: (await rejoin.json()).id })).ok()).toBe(true);
        expect((await page.request.get('/api/workspace/export')).status()).toBe(403);
        const memberWrite = await page.request.post('/api/actions/execute', {
            data: { organizationId: org.id, actionId: 'query.execute', input: { connectionId, sql: 'INSERT INTO sample VALUES (43)' } },
        });
        expect(memberWrite.status(), await memberWrite.text()).toBe(200);
        const check = new Database(file, { readonly: true });
        try {
            expect(check.prepare('SELECT count(*) AS n FROM sample WHERE value = 43').get()).toEqual({ n: 1 });
        } finally {
            check.close();
        }
        expect((await command('leave', {})).ok()).toBe(true);
        expect((await page.request.get('/api/organization/access', { params: { organizationId: org.id } })).status()).toBe(403);
    } finally {
        await invited.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test('anonymous workspace survives signup with one active owner', async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const post = (route: string, data: Record<string, unknown> = {}) => page.request.post(route, { headers: { origin }, data });
    const guest = await post('/api/auth/sign-in/anonymous');
    expect(guest.status(), await guest.text()).toBe(200);
    const started = await post('/api/auth/anonymous/bootstrap');
    expect(started.status(), await started.text()).toBe(200);
    const orgId = (await started.json()).organizationId;
    expect(orgId).toBeTruthy();
    const registered = await post('/api/auth/sign-up/email', { email: 'upgrade-' + randomUUID() + '@example.test', name: 'Upgraded user', password: 'Example-password-12345' });
    expect(registered.status(), await registered.text()).toBe(200);
    const access = await page.request.get('/api/organization/access');
    expect(access.status(), await access.text()).toBe(200);
    const current = (await access.json()).data.access;
    expect(current.role).toBe('owner');
    const directory = await page.request.get('/api/organization/members', { params: { organizationId: current.organizationId } });
    expect(directory.status(), await directory.text()).toBe(200);
    expect((await directory.json()).members.filter((m: { role: string }) => m.role === 'owner').map((m: { userId: string }) => m.userId)).toEqual([current.userId]);
});

test('invite before registration opens the inviting workspace without creating a personal one', async ({ page, playwright, baseURL }) => {
    test.setTimeout(150_000);
    const origin = new URL(baseURL!).origin;
    const owner = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin } });
    const id = randomUUID();
    const email = 'invited-' + id + '@example.test';
    try {
        const signup = await owner.post('/api/auth/sign-up/email', {
            data: { name: 'Workspace owner', email: 'owner-' + id + '@example.test', password: 'Example-password-12345' },
        });
        expect(signup.status(), await signup.text()).toBe(200);
        const [team] = await (await owner.get('/api/auth/organization/list')).json();
        const invitation = await owner.post('/api/auth/organization/invite-member', { data: { organizationId: team.id, email: email.toUpperCase(), role: 'viewer' } });
        expect(invitation.status(), await invitation.text()).toBe(200);
        const path = '/organization/accept-invitation?invitationId=' + (await invitation.json()).id;
        await page.goto(path);
        await page.getByRole('link', { name: 'Sign up', exact: true }).click();
        await page.locator('input[name=name]').fill('Invited viewer');
        await page.locator('input[name=email]').fill(email);
        await page.locator('input[name=password]').fill('Example-password-12345');
        await page.locator('button[type=submit]').click();
        const accept = page.getByRole('button', { name: 'Accept invitation' });
        await expect(accept).toBeVisible({ timeout: 40_000 });
        expect(await (await page.request.get('/api/auth/organization/list')).json()).toEqual([]);
        const reportPageRequests: string[] = [];
        page.on('request', request => {
            if (request.resourceType() === 'fetch') reportPageRequests.push(new URL(request.url()).pathname);
        });
        await accept.click();
        await expect(page).toHaveURL('/' + team.slug + '/reports', { timeout: 40_000 });
        await expect(page.getByText('No reports yet', { exact: true })).toBeVisible();
        expect(reportPageRequests).not.toContain('/api/data-agent');
        expect(reportPageRequests).not.toContain('/api/result-sets/cleanup');
        await expect(page.getByRole('combobox', { name: 'Analysis scope' })).toHaveCount(0);
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: /forbidden/i })).toHaveCount(0);
        expect((await page.request.get('/api/data-agent')).status()).toBe(403);
        expect((await page.request.post('/api/result-sets/cleanup')).status()).toBe(403);
        const session = await (await page.request.get('/api/auth/get-session')).json();
        expect(session.session.activeOrganizationId).toBe(team.id);
        expect((await (await page.request.get('/api/auth/organization/list')).json()).map((org: { id: string }) => org.id)).toEqual([team.id]);
        await page.goto(path);
        await expect(page.getByRole('alert').filter({ hasText: 'This invitation is unavailable' })).toBeVisible();
    } finally {
        await owner.dispose();
    }
});
