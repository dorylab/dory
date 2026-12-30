import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { desktopSessionBinding, writeDesktopAuthSnapshot } from '../../lib/auth/desktop-auth-snapshot';
import { desktopGuestTaskGuard } from '../../lib/server/apps/desktop-guest-tasks';
import { isPluginTaskOrigin } from '../../lib/server/apps/requests';

test('only the opted-in desktop guest connection and its current configuration can run plugin tasks', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dory-guest-tasks-'));
    const before = process.env;
    process.env = { ...before, DORY_RUNTIME: 'desktop', DORY_DESKTOP_USER_DATA_PATH: dir };
    t.after(() => {
        process.env = before;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const headers = new Headers({ cookie: 'better-auth.session_token=device-token' });
    const file = path.join(dir, 'desktop-guest-plugin-writes.json');
    const target = { userId: 'guest', organizationId: 'local', connectionId: 'app_test', appId: 'test.source', configVersion: 1 };
    const workspace = { id: 'local', slug: 'local', name: 'Local' };
    const save = (isAnonymous = true, sessionBinding = desktopSessionBinding(headers)) =>
        writeDesktopAuthSnapshot({
            user: { id: 'guest', name: null, email: null, image: null, emailVerified: false, isAnonymous },
            sessionBinding,
            localWorkspace: workspace,
            activeOrganizationId: workspace.id,
            organization: workspace,
        });
    const check = desktopGuestTaskGuard(headers, target);
    save();
    assert.equal(check(), false);
    fs.writeFileSync(file, '{invalid');
    assert.equal(check(), false);
    fs.writeFileSync(file, JSON.stringify([target]));
    assert.equal(check(), true);
    assert.equal(desktopGuestTaskGuard(new Headers(), target)(), false);
    assert.equal(desktopGuestTaskGuard(new Headers({ cookie: 'better-auth.session_token=other' }), target)(), false);
    for (const delta of [{ connectionId: 'app_other' }, { appId: 'other' }, { configVersion: 2 }, { userId: 'other' }, { organizationId: 'cloud' }]) {
        assert.equal(desktopGuestTaskGuard(headers, { ...target, ...delta })(), false);
    }
    for (const runtime of ['web', 'docker']) {
        process.env.DORY_RUNTIME = runtime;
        assert.equal(check(), false);
    }
    process.env.DORY_RUNTIME = 'desktop';
    save(false);
    assert.equal(check(), false);
    save(true, 'new-session');
    assert.equal(check(), false);
    save();
    assert.equal(check(), true);
    fs.unlinkSync(file);
    assert.equal(check(), false);
});

test('desktop plugin tasks match the Electron listener while Web keeps its configured external origin', t => {
    const before = process.env;
    const cloud = 'https://dory.example';
    process.env = { ...before, DORY_RUNTIME: 'desktop', PORT: '45678', BETTER_AUTH_URL: cloud };
    t.after(() => {
        process.env = before;
    });
    const loopback = '127.0.0.1:45678';
    const local = 'http://' + loopback;
    const request = (origin: string, host = loopback, site = 'same-origin') =>
        new Request(local + '/api/apps/tasks', { headers: { host, origin, 'sec-fetch-site': site, 'x-forwarded-host': 'foreign.example' } });
    assert.equal(isPluginTaskOrigin(request(local)), true);
    assert.equal(isPluginTaskOrigin(request(cloud)), false);
    assert.equal(isPluginTaskOrigin(request('http://127.0.0.1:45679')), false);
    assert.equal(isPluginTaskOrigin(request(local, 'foreign.example')), false);
    assert.equal(isPluginTaskOrigin(request('https://foreign.example')), false);
    assert.equal(isPluginTaskOrigin(request(local, loopback, 'cross-site')), false);
    assert.equal(isPluginTaskOrigin(request('null')), false);
    delete process.env.PORT;
    assert.equal(isPluginTaskOrigin(request(local)), false);
    process.env.DORY_RUNTIME = 'web';
    assert.equal(isPluginTaskOrigin(request(local)), false);
    assert.equal(isPluginTaskOrigin(request(cloud)), true);
    assert.equal(isPluginTaskOrigin(request(cloud, loopback, 'cross-site')), false);
});
