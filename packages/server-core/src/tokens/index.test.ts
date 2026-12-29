import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { DBService } from '@dory/database';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import { createDoryMcpToken, listDoryMcpTokens, revokeDoryMcpToken, resolveDoryOrganizationAccess, readDesktopAuthSnapshotAccess } from './index';

test('Desktop can recover the previous identity for a subsequent authority lookup', t => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dory-server-core-auth-snapshot-'));
    t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
    const snapshotPath = path.join(userDataDir, 'desktop-auth-snapshot.json');

    fs.writeFileSync(
        snapshotPath,
        JSON.stringify({
            version: 1,
            user: {
                id: 'user_1',
            },
            activeOrganizationId: 'org_1',
            access: {
                source: 'desktop_cloud',
                organizationId: 'org_1',
                userId: 'user_1',
                isMember: true,
                role: 'owner',
                permissions: {
                    organization: { read: true, update: true, delete: true },
                    member: { read: true, create: true, update: true, delete: true },
                    invitation: { read: true, create: true, cancel: true },
                    workspace: { read: true, write: true },
                    connection: { read: true, create: true, update: true, delete: true },
                },
                organization: {
                    id: 'org_1',
                    slug: 'team',
                    name: 'Team',
                },
            },
            accessExpiresAt: '2020-01-01T00:00:00.000Z',
            expiresAt: '2020-01-01T00:00:00.000Z',
        }),
    );

    const snapshot = readDesktopAuthSnapshotAccess({
        userDataDir,
        now: Date.parse('2030-01-01T00:00:00.000Z'),
    });

    assert.equal(snapshot?.userId, 'user_1');
    assert.equal(snapshot?.organizationId, 'org_1');
    assert.equal(snapshot?.access.role, 'owner');
});

test('Desktop CLI and MCP recheck current grants and deny old or offline snapshots', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dory-rbac-ticket-'));
    const local = { role: 'owner', organizationId: 'org', userId: 'user', isMember: true, permissions: getOrganizationPermissionMap('owner') };
    const record = { user: { id: 'user' }, activeOrganizationId: 'org', access: local };
    const file = path.join(dir, 'desktop-auth-snapshot.json');
    const overrides = { DORY_RUNTIME: 'headless', DORY_STORAGE_PROFILE: 'desktop', DORY_CLOUD_API_URL: 'http://127.0.0.1:1', DORY_DESKTOP_USER_DATA_PATH: dir };
    const original = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
    Object.assign(process.env, overrides);
    t.after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        for (const [key, value] of Object.entries(original))
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
    });
    const current = () => resolveDoryOrganizationAccess({} as DBService, 'org', 'user');
    fs.writeFileSync(file, JSON.stringify(record));
    await assert.rejects(current(), { status: 403 });
    fs.writeFileSync(file, JSON.stringify({ ...record, accessTicket: 'ticket' }));
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ data: { access: { ...local, role: 'viewer', permissions: getOrganizationPermissionMap('viewer') } } }),
    );
    const viewer = (await current()).permissions;
    assert.equal(viewer.sql.read, false);
    assert.equal(viewer.report.read, true);
    assert.equal(viewer.report.write, false);
    assert.equal(viewer.work.read, false);
    // Electron serves CLI actions in its own web process without a headless storage profile.
    delete process.env.DORY_STORAGE_PROFILE;
    process.env.DORY_RUNTIME = 'desktop';
    assert.equal((await current()).role, 'viewer');
    fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }));
    await assert.rejects(current(), { status: 403 });
    const db = {} as DBService;
    await assert.rejects(listDoryMcpTokens(db, 'org', 'user'), { status: 403 });
    await assert.rejects(createDoryMcpToken({ db, organizationId: 'org', userId: 'user' }), { status: 403 });
    await assert.rejects(revokeDoryMcpToken(db, 'org', 'user', 'token'), { status: 403 });
    fetch.mock.mockImplementation(async () => {
        throw new Error('offline');
    });
    await assert.rejects(current(), { status: 403 });
    assert.equal(fetch.mock.callCount(), 7);
});

test('headless bootstrap cannot grant or automatically pick a personal memory token', async () => {
    const { getFirstActiveDoryMcpToken, MCP_PERSONAL_MEMORY_SCOPE } = await import('./index');
    const tokens = [
        { id: 'private', enabled: true, scopes: ['read', MCP_PERSONAL_MEMORY_SCOPE] },
        { id: 'ordinary', enabled: true, scopes: ['read'] },
    ];
    const db = {
        organizations: { resolveAccess: async () => ({ isMember: true }) },
        mcp: { listTokensForUser: async () => tokens },
    } as unknown as DBService;
    await assert.rejects(createDoryMcpToken({ db, organizationId: 'org', userId: 'bootstrap', scopes: [MCP_PERSONAL_MEMORY_SCOPE] }), { status: 403 });
    assert.equal((await getFirstActiveDoryMcpToken(db, 'org', 'bootstrap'))?.id, 'ordinary');
    tokens.pop();
    assert.equal(await getFirstActiveDoryMcpToken(db, 'org', 'bootstrap'), null);
});
