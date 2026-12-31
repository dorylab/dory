// Bundled into the standalone Electron main process by scripts/bundle-apps.cjs.
import { probeCompatibleRuntime } from '@dory/shared/utils/local-runtime';
export { claimRuntimeLock, runtimeProtocol } from '@dory/shared/utils/local-runtime';

export function probeDesktopRuntime(state: { baseUrl: string; secret: string }) {
    return probeCompatibleRuntime(state, ['/api/health']);
}
