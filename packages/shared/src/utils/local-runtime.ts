import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const runtimeProtocol = 1;
export const runtimeSecretHeader = 'x-dory-runtime-secret';
export const usagePrivacyVersion = 1;

type RuntimeEndpoint = { baseUrl: string; secret: string };
type RuntimePaths = { lockPath: string; statePath: string };

export async function probeCompatibleRuntime(state: RuntimeEndpoint, paths: string[]): Promise<boolean> {
    for (const path of paths) {
        let payload: { ok?: unknown; protocolVersion?: unknown; aiUsagePrivacy?: unknown };
        try {
            const response = await fetch(state.baseUrl + path, {
                headers: { [runtimeSecretHeader]: state.secret },
                signal: AbortSignal.timeout(3000),
                redirect: 'error',
            });
            if (!response.ok) continue;
            payload = await response.json();
        } catch {
            continue;
        }
        if (payload?.ok !== true || payload.protocolVersion == null) continue;
        // A successful protocol-v1 probe alone also matches older runtimes that
        // still send content to Langfuse. Keep wire compatibility for old clients.
        if (payload.protocolVersion !== runtimeProtocol || payload.aiUsagePrivacy !== usagePrivacyVersion) {
            throw new Error('Incompatible Dory Local Runtime. Stop the existing service and restart it with this version of Dory.');
        }
        return true;
    }
    return false;
}

function ownerIsGone(file: string) {
    let pid: number;
    try {
        pid = JSON.parse(readFileSync(file, 'utf8')).pid;
        if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    } catch {
        // A process may still be writing the file.
        return false;
    }
    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
}

function busy() {
    return new Error('Dory Local Runtime is already running or its owner could not be verified. Stop the existing service and restart Dory.');
}

// The runtime may be starting, unhealthy or too old to answer a probe. Only a
// confirmed dead owner permits recovery. Serialize competing stale-lock removals.
export function claimRuntimeLock({ lockPath, statePath }: RuntimePaths) {
    mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
    if (existsSync(statePath) && !ownerIsGone(statePath)) throw busy();
    let fd: number;
    try {
        fd = openSync(lockPath, 'wx', 0o600);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const recoveryPath = lockPath + '.reclaim';
        let recovery: number;
        try {
            recovery = openSync(recoveryPath, 'wx', 0o600);
        } catch {
            throw busy();
        }
        try {
            if (!ownerIsGone(lockPath) || (existsSync(statePath) && !ownerIsGone(statePath))) throw busy();
            rmSync(lockPath);
            fd = openSync(lockPath, 'wx', 0o600);
        } finally {
            closeSync(recovery);
            rmSync(recoveryPath, { force: true });
        }
    }

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        try {
            const owned = fstatSync(fd);
            const current = statSync(lockPath, { throwIfNoEntry: false });
            if (current?.ino !== owned.ino || current.dev !== owned.dev) return;
            rmSync(statePath, { force: true });
            rmSync(lockPath, { force: true });
        } finally {
            closeSync(fd);
        }
    };
    try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
        rmSync(statePath, { force: true });
        return release;
    } catch (error) {
        release();
        throw error;
    }
}
