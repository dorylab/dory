import path from 'node:path';

type RuntimeProfile = {
    baseUrl: string;
    profile: string;
    dbType: string;
    pglitePath?: string;
    userDataDir?: string;
};

/** Only trust the Desktop workspace that belongs to this app distribution. */
export function matchesDesktopRuntime(state: RuntimeProfile, userDataPath: string, databasePath: string) {
    if (state.profile !== 'desktop' || state.dbType !== 'pglite' || !state.pglitePath || !state.userDataDir) return false;
    if (path.resolve(state.userDataDir) !== path.resolve(userDataPath) || path.resolve(state.pglitePath) !== path.resolve(databasePath)) return false;
    try {
        const origin = new URL(state.baseUrl);
        return origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) && origin.origin === state.baseUrl;
    } catch {
        return false;
    }
}

export function runtimeOwnerAlive(pid: number) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}
