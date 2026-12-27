import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    backgroundAction,
    backgroundFlag,
    createBackgroundSettings,
    linuxLoginItem,
    nativeLoginItem,
    noLoginItem,
    reportSettings,
    shouldStayResident,
    startupMode,
    trustedBackgroundOrigin,
} from '../../apps/electron/main/report-background-settings';
import { matchesDesktopRuntime, runtimeOwnerAlive } from '../../apps/electron/main/runtime-ownership';

test('startup is opt-in and user opens, shutdown, installer and full exit bypass the tray', () => {
    const enabled = reportSettings({ mode: 'enabled', login: true });
    const paused = reportSettings({ mode: 'paused', login: true });
    assert.equal(startupMode(enabled, false, true), 'background');
    assert.equal(startupMode(enabled, true, false), 'background');
    assert.equal(startupMode(enabled, false, false), 'foreground');
    assert.equal(startupMode(paused, true, false), 'exit');
    assert.equal(startupMode(paused, false, true), 'foreground');
    assert.equal(startupMode(reportSettings({ mode: 'disabled', login: true }), true, false), 'exit');
    assert.equal(reportSettings({ mode: 1, login: true }).login, false);
    for (const ready of [true, false]) {
        assert.equal(shouldStayResident({ ready, systemShutdown: false, quitting: false }), ready);
        assert.equal(shouldStayResident({ ready, systemShutdown: true, quitting: false }), false);
        assert.equal(shouldStayResident({ ready, systemShutdown: false, quitting: true }), false);
    }
});

test('Windows and macOS use native per-user login options only on explicit opt-in, restore after pause, and remove on disable', () => {
    for (const platform of ['win32', 'darwin'] as const) {
        let saved: unknown;
        const updates: Electron.Settings[] = [];
        const login = nativeLoginItem(platform, 'com.dory.app', 'Dory.exe', {
            getLoginItemSettings: () => ({
                openAtLogin: Boolean(updates.at(-1)?.openAtLogin),
                status: 'not-registered',
                openAsHidden: false,
                wasOpenedAtLogin: false,
                wasOpenedAsHidden: false,
                restoreState: false,
                launchItems: [],
                executableWillLaunchAtLogin: false,
            }),
            setLoginItemSettings: next => updates.push(next),
        });
        let prefs = createBackgroundSettings(saved, login, value => {
            saved = value;
        });
        prefs.change('enable');
        assert.deepEqual(updates, []);
        prefs.change('login-on');
        assert.equal(prefs.status(true).loginStatus, 'on');
        assert.deepEqual(updates[0], platform === 'darwin' ? { openAtLogin: true } : { openAtLogin: true, name: 'com.dory.app.Reports', path: 'Dory.exe', args: [backgroundFlag] });
        prefs.change('pause');
        assert.equal(prefs.status(true).running, false);
        prefs = createBackgroundSettings(saved, login, value => {
            saved = value;
        });
        assert.equal(prefs.status(false).mode, 'paused');
        prefs.change('resume');
        prefs.change('resume');
        prefs.change('disable');
        prefs.change('disable');
        assert.deepEqual(
            updates.map(item => item.openAtLogin),
            [true, false, true, false],
        );
        assert.deepEqual(saved, { mode: 'disabled', login: false });
    }
});

test('Linux writes one escaped user autostart entry in a sandbox and preserves unrelated files', t => {
    const directory = mkdtempSync(path.join(tmpdir(), 'dory-reports-test-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const item = linuxLoginItem(directory, 'com.dory.test', '/opt/Dory "50%" $beta.AppImage');
    const target = path.join(directory, 'autostart/com.dory.test-reports.desktop');
    const report = path.join(directory, 'report');
    writeFileSync(report, 'unchanged');
    item.set(true);
    assert.equal(item.status(), 'on');
    assert.match(readFileSync(target, 'utf8'), /50%%/);
    assert.ok(readFileSync(target, 'utf8').includes(backgroundFlag));
    if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o600);
    item.set(false);
    assert.equal(item.status(), 'off');
    writeFileSync(target, 'other app');
    assert.throws(() => item.set(false), /already exists/);
    assert.equal(readFileSync(target, 'utf8'), 'other app');
    assert.equal(readFileSync(report, 'utf8'), 'unchanged');
    assert.equal(linuxLoginItem(directory, '../bad', '/usr/bin/thing').status(), 'unavailable');
    assert.equal(linuxLoginItem(directory, 'app', '/opt/Dory\nExec=other').status(), 'unavailable');
});

test('a failed preference write rolls back OS registration and existing login items remain untouched', () => {
    const options = { mode: 'enabled', login: false };
    const changes: boolean[] = [];
    const existing = createBackgroundSettings(options, { status: () => 'on', set: value => changes.push(value) }, () => {});
    assert.equal(existing.status(true).loginStatus, 'external');
    assert.throws(() => existing.change('login-on'));
    existing.change('disable');
    assert.deepEqual(changes, []);
    const service = createBackgroundSettings(options, { status: () => 'off', set: value => changes.push(value) }, () => {
        throw Error('disk full');
    });
    assert.throws(() => service.change('login-on'), /disk full/);
    assert.equal(service.status(true).login, false);
    assert.deepEqual(changes, [true, false]);
    assert.throws(() => createBackgroundSettings(options, noLoginItem, () => {}).change('login-on'));
});

test('only authorized actions and the same loopback origin can control residency', () => {
    const origin = 'http://127.0.0.1:3419';
    assert.equal(trustedBackgroundOrigin(origin + '/work', origin), true);
    for (const other of ['http://127.0.0.1:3420', 'https://127.0.0.1:3419', 'file:///tmp/test', 'https://dory.invalid', 'about:blank']) {
        assert.equal(trustedBackgroundOrigin(other, origin), false);
    }
    assert.equal(trustedBackgroundOrigin('https://dory.invalid', 'https://dory.invalid'), false);
    assert.equal(backgroundAction('pause'), 'pause');
    for (const action of ['quit', 'open', 'login', 1, undefined, { action: 'status' }]) assert.throws(() => backgroundAction(action));
});

test('only the matching Desktop PGlite runtime is reused and live owners remain protected', () => {
    const state = { profile: 'desktop', dbType: 'pglite', baseUrl: 'http://127.0.0.1:4137', pglitePath: '/profile/data/database', userDataDir: '/profile' };
    const matches = (patch: Partial<typeof state>) => matchesDesktopRuntime({ ...state, ...patch }, '/profile', '/profile/data/database');
    assert.equal(matches({}), true);
    for (const patch of [{ profile: 'headless' }, { dbType: 'postgres' }, { baseUrl: 'https://dory.invalid' }, { userDataDir: '/other' }, { pglitePath: '/beta' }])
        assert.equal(matches(patch), false);
    assert.equal(runtimeOwnerAlive(process.pid), true);
    assert.equal(runtimeOwnerAlive(-1), false);
});
