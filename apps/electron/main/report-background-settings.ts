import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { ReportBackgroundAction, ReportBackgroundState } from '@dory/shared/types/report-background';

export const backgroundFlag = '--dory-report-background';
type Settings = Pick<ReportBackgroundState, 'mode' | 'login'>;
export interface LoginItem {
    status: () => ReportBackgroundState['loginStatus'];
    set: (enabled: boolean) => void;
}
export const noLoginItem: LoginItem = {
    status: () => 'unavailable',
    set: () => {
        throw Error('Automatic startup unavailable');
    },
};

export function reportSettings(value: unknown): Settings {
    if (typeof value === 'object' && value && 'mode' in value && (value.mode === 'paused' || value.mode === 'enabled')) {
        return { mode: value.mode, login: 'login' in value && value.login === true };
    }
    return { mode: 'disabled', login: false };
}

export function backgroundAction(action: unknown): ReportBackgroundAction {
    switch (action) {
        case 'enable':
        case 'pause':
        case 'resume':
        case 'disable':
        case 'status':
        case 'login-on':
        case 'login-off':
            return action;
        default:
            throw Error('Invalid background action');
    }
}

export function trustedBackgroundOrigin(senderUrl: string, serverUrl: string) {
    try {
        const origin = new URL(serverUrl);
        return ['http:', 'https:'].includes(origin.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) && new URL(senderUrl).origin === origin.origin;
    } catch {
        return false;
    }
}

export function startupMode(settings: Settings, flag: boolean, macLogin: boolean) {
    if (flag && (!settings.login || settings.mode !== 'enabled')) return 'exit';
    return settings.mode === 'enabled' && settings.login && (flag || macLogin) ? 'background' : 'foreground';
}

export function shouldStayResident(options: { ready: boolean; quitting: boolean; systemShutdown: boolean }) {
    return options.ready && !options.quitting && !options.systemShutdown;
}

// The OS registration belongs to this user and installation only. Never edit another login entry.
export function linuxLoginItem(configHome: string, appId: string, executable: string): LoginItem {
    if (!isAbsolute(configHome) || !isAbsolute(executable) || !/^[\w.-]+$/.test(appId) || /[\x00-\x1f]/.test(executable)) return noLoginItem;
    const directory = join(configHome, 'autostart');
    const file = join(directory, appId + '-reports.desktop');
    // Desktop Entry Exec uses two layers of escaping, and % introduces a field code.
    const quoted = executable
        .replace(/["`$\\]/g, char => '\\' + char)
        .replace(/\\/g, '\\\\')
        .replace(/%/g, '%%');
    const marker = 'X-Dory-Report-Background=' + appId;
    const entry = ['[Desktop Entry]', 'Type=Application', 'Name=Dory Reports', 'Exec="' + quoted + '" ' + backgroundFlag, 'Terminal=false', marker, ''].join('\n');
    const status = () => {
        if (!existsSync(file)) return 'off' as const;
        const value = readFileSync(file, 'utf8');
        if (!value.split('\n').includes(marker)) return 'external' as const;
        return value === entry ? ('on' as const) : ('blocked' as const);
    };
    return {
        status,
        set(enabled) {
            const current = status();
            if (current === 'external') throw Error('Autostart entry already exists');
            if (!enabled) {
                if (current !== 'off') rmSync(file);
                return;
            }
            if (current === 'on') return;
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            if (current === 'blocked') rmSync(file);
            writeFileSync(file, entry, { flag: 'wx', mode: 0o600 });
        },
    };
}

export function nativeLoginItem(
    platform: 'darwin' | 'win32',
    appId: string,
    executable: string,
    host: Pick<Electron.App, 'getLoginItemSettings' | 'setLoginItemSettings'>,
): LoginItem {
    const options = platform === 'win32' ? { path: executable, args: [backgroundFlag] } : {};
    return {
        status() {
            const state = host.getLoginItemSettings(options);
            if (state.status === 'requires-approval') return 'blocked';
            if (state.openAtLogin) return 'on';
            if (platform === 'win32' && state.executableWillLaunchAtLogin) return 'external';
            return 'off';
        },
        set(enabled) {
            host.setLoginItemSettings({ ...options, ...(platform === 'win32' ? { name: appId + '.Reports' } : {}), openAtLogin: enabled });
        },
    };
}

export function createBackgroundSettings(initial: unknown, loginItem: LoginItem, persist: (next: Settings) => void) {
    let current = reportSettings(initial);
    function status(running: boolean): ReportBackgroundState {
        let loginStatus: ReportBackgroundState['loginStatus'];
        try {
            loginStatus = loginItem.status();
        } catch {
            loginStatus = 'unavailable';
        }
        if (!(current.mode === 'enabled' && current.login) && (loginStatus === 'on' || loginStatus === 'blocked')) loginStatus = 'external';
        if (current.login && current.mode === 'enabled' && loginStatus === 'off') loginStatus = 'blocked';
        return { ...current, running: current.mode === 'enabled' && running, loginStatus };
    }
    function change(action: ReportBackgroundAction) {
        if (action === 'status') return;
        let next: Settings;
        switch (action) {
            case 'enable':
            case 'resume':
                next = { ...current, mode: 'enabled' };
                break;
            case 'disable':
                next = { mode: 'disabled', login: false };
                break;
            case 'pause':
                next = { ...current, mode: current.mode === 'disabled' ? 'disabled' : 'paused' };
                break;
            case 'login-on':
            case 'login-off':
                if (current.mode !== 'enabled') throw Error('Background service is not enabled');
                next = { ...current, login: action === 'login-on' };
                break;
        }
        const owned = current.mode === 'enabled' && current.login;
        const required = next.mode === 'enabled' && next.login;
        if (required && !owned && status(false).loginStatus !== 'off') throw Error('Login is managed separately');
        if (owned !== required) loginItem.set(required);
        try {
            persist(next);
        } catch (error) {
            if (owned !== required) loginItem.set(owned);
            throw error;
        }
        current = next;
    }
    return { status, change };
}
