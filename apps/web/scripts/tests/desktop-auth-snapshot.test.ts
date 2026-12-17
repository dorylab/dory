import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    boundDesktopSnapshot,
    desktopSessionBinding,
    buildDesktopAuthSnapshotBootstrapState,
    buildDesktopAuthSnapshotSession,
    clearDesktopAuthSnapshot,
    getDesktopAuthSnapshotPath,
    readDesktopAuthSnapshot,
    writeDesktopAuthSnapshot,
    type DesktopAuthSnapshotInput,
} from '../../lib/auth/desktop-auth-snapshot';
import { resolveDesktopBillingTarget } from '../../lib/billing/desktop-target';
import { getDeviceWorkspace } from '../../lib/auth/desktop-workspace-directory';
import { canManageResultSetStorage } from '../../lib/server/authz/result-set-storage';
import { desktopWorkspaceAccess } from '../../lib/server/authz/desktop-workspace';
import { PERMANENT_SESSION_EXPIRES_AT } from '../../lib/auth/session-lifetime';
import type { OrganizationAccess } from '../../lib/server/authz/types';

function createTempUserDataPath() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'dory-desktop-auth-snapshot-'));
}

function desktopEnv(userDataPath: string) {
    return {
        DORY_RUNTIME: 'desktop',
        DORY_DESKTOP_USER_DATA_PATH: userDataPath,
    };
}

function organizationAccess(overrides: Partial<OrganizationAccess> = {}): OrganizationAccess {
    return {
        source: 'desktop_cloud',
        organizationId: 'org_1',
        userId: 'user_1',
        isMember: true,
        role: 'owner',
        permissions: getOrganizationPermissionMap('owner'),
        organization: {
            id: 'org_1',
            slug: 'team',
            name: 'Team',
        },
        ...overrides,
    };
}

function snapshotInput(overrides: Partial<DesktopAuthSnapshotInput> = {}): DesktopAuthSnapshotInput {
    return {
        user: {
            id: 'user_1',
            email: 'user@example.com',
            name: 'User',
            image: null,
            emailVerified: true,
        },
        activeOrganizationId: 'org_1',
        organization: {
            id: 'org_1',
            slug: 'team',
            name: 'Team',
        },
        access: organizationAccess(),
        ...overrides,
    };
}

test('desktop auth snapshot returns null when missing', () => {
    const userDataPath = createTempUserDataPath();

    assert.equal(readDesktopAuthSnapshot({ env: desktopEnv(userDataPath), now: 1_000 }), null);
});

test('desktop auth snapshot ignores non-desktop runtime', () => {
    const userDataPath = createTempUserDataPath();
    const env = {
        DORY_RUNTIME: 'web',
        DORY_DESKTOP_USER_DATA_PATH: userDataPath,
    };

    assert.equal(getDesktopAuthSnapshotPath(env), null);
    assert.equal(writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 }), null);
    assert.equal(readDesktopAuthSnapshot({ env, now: 1_000 }), null);
});

test('desktop auth snapshot ignores corrupt json', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);
    const snapshotPath = getDesktopAuthSnapshotPath(env);

    assert.ok(snapshotPath);
    fs.writeFileSync(snapshotPath, '{bad json');

    assert.equal(readDesktopAuthSnapshot({ env, now: 1_000 }), null);
});

test('desktop auth snapshot keeps legacy data after its recorded expiry', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);
    const snapshotPath = getDesktopAuthSnapshotPath(env);

    writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 });
    assert.ok(snapshotPath);

    const legacySnapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    legacySnapshot.expiresAt = '2020-01-01T00:00:00.000Z';
    legacySnapshot.accessExpiresAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(snapshotPath, JSON.stringify(legacySnapshot));

    const read = readDesktopAuthSnapshot({ env, now: Date.parse('2030-01-01T00:00:00.000Z') });
    assert.equal(read?.user.id, 'user_1');
    assert.equal(read?.access?.userId, 'user_1');
    assert.equal(read?.expiresAt, PERMANENT_SESSION_EXPIRES_AT);
    assert.equal(read?.accessExpiresAt, PERMANENT_SESSION_EXPIRES_AT);
});

test('desktop auth snapshot writes, reads, and builds bootstrap session', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);

    const written = writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 });
    const read = readDesktopAuthSnapshot({ env, now: 2_000 });

    assert.deepEqual(read, written);
    assert.equal(read?.user.id, 'user_1');
    assert.equal(read?.organization?.slug, 'team');
    assert.equal(read?.access?.userId, 'user_1');
    assert.equal(read?.access?.permissions.connection.read, true);
    assert.equal(read?.accessUpdatedAt, '1970-01-01T00:00:01.000Z');
    assert.equal(read?.accessExpiresAt, PERMANENT_SESSION_EXPIRES_AT);

    const session = buildDesktopAuthSnapshotSession(read!);
    assert.equal(session.user.id, 'user_1');
    assert.equal(session.session.userId, 'user_1');
    assert.equal(session.session.activeOrganizationId, 'org_1');
    assert.equal(session.session.expiresAt.toISOString(), read?.expiresAt);
});

test('desktop auth snapshot and cached access do not expire with time', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);
    const written = writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 });
    const farFuture = Date.parse('2500-01-01T00:00:00.000Z');

    assert.equal(written?.expiresAt, PERMANENT_SESSION_EXPIRES_AT);
    assert.equal(written?.accessExpiresAt, PERMANENT_SESSION_EXPIRES_AT);
    assert.equal(readDesktopAuthSnapshot({ env, now: farFuture })?.user.id, 'user_1');
    assert.equal(readDesktopAuthSnapshot({ env, now: farFuture })?.access?.userId, 'user_1');
});

test('desktop auth snapshot keeps legacy snapshots without access usable for bootstrap', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);
    const snapshot = writeDesktopAuthSnapshot(snapshotInput({ access: null }), { env, now: 1_000 });
    const read = readDesktopAuthSnapshot({ env, now: 2_000 });

    assert.deepEqual(read, snapshot);
    assert.equal(read?.access, null);

    const state = buildDesktopAuthSnapshotBootstrapState(read!);
    assert.equal(state.session.user.id, 'user_1');
    assert.equal(state.organization?.id, 'org_1');
});

test('desktop auth snapshot bootstrap state reuses matching organization', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);
    const snapshot = writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 });

    assert.ok(snapshot);

    const stateBySlug = buildDesktopAuthSnapshotBootstrapState(snapshot, { organizationSlugOrId: 'team' });
    assert.equal(stateBySlug.session.user.id, 'user_1');
    assert.equal(stateBySlug.organization?.id, 'org_1');

    const stateByOtherSlug = buildDesktopAuthSnapshotBootstrapState(snapshot, { organizationSlugOrId: 'other-team' });
    assert.equal(stateByOtherSlug.session.user.id, 'user_1');
    assert.equal(stateByOtherSlug.activeOrganizationId, 'org_1');
    assert.equal(stateByOtherSlug.organization, null);
});

test('desktop auth snapshot clear removes persisted state', () => {
    const userDataPath = createTempUserDataPath();
    const env = desktopEnv(userDataPath);

    writeDesktopAuthSnapshot(snapshotInput(), { env, now: 1_000 });
    clearDesktopAuthSnapshot({ env });

    assert.equal(readDesktopAuthSnapshot({ env, now: 2_000 }), null);
});

test('offline access requires the credential enrolled on this device and its private workspace', () => {
    const headers = new Headers({ cookie: 'better-auth.session_token=verified.signature' });
    const sessionBinding = desktopSessionBinding(headers, 'verified');
    assert.ok(sessionBinding);
    assert.equal(desktopSessionBinding(headers, 'another-token'), undefined);
    const input = snapshotInput();
    const env = desktopEnv(createTempUserDataPath());
    writeDesktopAuthSnapshot({ ...input, sessionBinding, localWorkspace: input.organization! }, { env });
    const snapshot = readDesktopAuthSnapshot({ env });
    assert.ok(snapshot);
    assert.ok(boundDesktopSnapshot(headers, snapshot));
    const access = desktopWorkspaceAccess(snapshot, 'org_1', 'user_1');
    assert.ok(access);
    assert.equal(access.source, 'local');
    assert.equal(access.isMember, true);
    assert.equal(access.role, 'owner');
    assert.equal(access.permissions.sql.read, true);
    assert.equal(access.permissions.connection.create, true);
    assert.equal(access.permissions.workspace.write, true);
    assert.equal(access.permissions.organization.transfer, false);
    assert.equal(access.permissions.member.create, false);
    assert.equal(access.permissions.ac.read, false);
    assert.equal(access.permissions.invitation.create, false);
    assert.equal(access.permissions.billing.manage, false);
    const guest = { ...snapshot, user: { ...snapshot.user, isAnonymous: true } };
    const guestAccess = desktopWorkspaceAccess(guest, 'org_1', 'user_1');
    assert.ok(guestAccess);
    assert.equal(guestAccess.role, null);
    for (const local of [access, guestAccess]) {
        assert.equal(local.permissions.organization.update, false);
        assert.equal(canManageResultSetStorage(local), true);
        assert.equal(canManageResultSetStorage({ ...local, isMember: false }), false);
    }
    assert.equal(desktopWorkspaceAccess({ ...snapshot, sessionBinding: undefined }, 'org_1', 'user_1'), null);
    assert.equal(desktopWorkspaceAccess(snapshot, 'org_2', 'user_1'), null);
    assert.equal(desktopWorkspaceAccess(snapshot, 'org_1', 'user_2'), null);
    for (const cookie of ['', 'better-auth.session_token=other', 'better-auth.session_token=verified.signature; __Secure-better-auth.session_token=other']) {
        assert.equal(boundDesktopSnapshot(new Headers({ cookie }), snapshot), null);
    }
    assert.equal(boundDesktopSnapshot(headers, writeDesktopAuthSnapshot(input, { env })), null);
});

test('shared workspaces still require organization update permission to manage result storage', () => {
    for (const source of ['local', 'desktop_cloud'] as const) {
        const member = organizationAccess({ source, role: 'member', permissions: getOrganizationPermissionMap('member') });
        assert.equal(canManageResultSetStorage(member), false);
        assert.equal(canManageResultSetStorage(organizationAccess({ source })), true);
    }
});

test('device ownership is independent of cloud membership and does not grant billing access', () => {
    const env = desktopEnv(createTempUserDataPath());
    const localWorkspace = { id: 'local_1', slug: 'device', name: 'Workspace' };
    for (const access of [null, organizationAccess({ role: 'member', permissions: getOrganizationPermissionMap('member') })]) {
        const snapshot = writeDesktopAuthSnapshot(snapshotInput({ sessionBinding: 'binding', localWorkspace, access }), { env });
        assert.ok(snapshot);
        assert.equal(desktopWorkspaceAccess(snapshot, localWorkspace.id, snapshot.user.id)?.role, 'owner');
        assert.equal(resolveDesktopBillingTarget(snapshot, localWorkspace.id)?.canManage, false);
    }
});

test('device workspaces survive signing out and isolate accounts that used the same cloud team', () => {
    const dir = createTempUserDataPath();
    const previous = { runtime: process.env.DORY_RUNTIME, dir: process.env.DORY_DESKTOP_USER_DATA_PATH };
    process.env.DORY_RUNTIME = 'desktop';
    process.env.DORY_DESKTOP_USER_DATA_PATH = dir;
    try {
        const legacy = { id: 'legacy-workspace', slug: 'original', name: 'Original' };
        assert.deepEqual(getDeviceWorkspace('first-user', 'First', legacy), legacy);
        clearDesktopAuthSnapshot();
        assert.deepEqual(getDeviceWorkspace('first-user', 'Renamed'), legacy);
        const other = getDeviceWorkspace('second-user', 'Second', legacy);
        assert.notEqual(other.id, legacy.id);
        assert.deepEqual(getDeviceWorkspace('second-user', 'Second'), other);
    } finally {
        if (previous.runtime === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = previous.runtime;
        if (previous.dir === undefined) delete process.env.DORY_DESKTOP_USER_DATA_PATH;
        else process.env.DORY_DESKTOP_USER_DATA_PATH = previous.dir;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('desktop billing uses the bound cloud organization, never the device workspace as a substitute', () => {
    const env = desktopEnv(createTempUserDataPath());
    const localWorkspace = { id: 'local_1', slug: 'device', name: 'Workspace' };
    const snapshot = writeDesktopAuthSnapshot(snapshotInput({ sessionBinding: 'binding', localWorkspace }), { env });
    assert.ok(snapshot);
    const expected = { id: 'org_1', slug: 'team', canManage: true };
    assert.deepEqual(resolveDesktopBillingTarget(snapshot, 'device'), expected);
    assert.deepEqual(resolveDesktopBillingTarget(snapshot, 'local_1'), expected);
    assert.equal(resolveDesktopBillingTarget(null, 'device'), null);
    assert.equal(resolveDesktopBillingTarget(snapshot, 'other'), null);
    assert.equal(resolveDesktopBillingTarget({ ...snapshot, sessionBinding: undefined }, 'device'), null);
    assert.equal(resolveDesktopBillingTarget({ ...snapshot, user: { ...snapshot.user, isAnonymous: true } }, 'device'), null);
    assert.equal(resolveDesktopBillingTarget({ ...snapshot, activeOrganizationId: 'other' }, 'device'), null);
    assert.equal(resolveDesktopBillingTarget({ ...snapshot, organization: null }, 'device'), null);
    for (const access of [null, organizationAccess({ role: 'member' }), organizationAccess({ organizationId: 'other' }), organizationAccess({ userId: 'other' })]) {
        assert.deepEqual(resolveDesktopBillingTarget({ ...snapshot, access }, 'device'), { ...expected, canManage: false });
    }
});
