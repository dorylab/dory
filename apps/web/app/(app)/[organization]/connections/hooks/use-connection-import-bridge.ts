import { useSyncExternalStore } from 'react';
import { isDesktopRuntime } from '@dory/shared/runtime';

const subscribeDesktop = () => () => {};
const getImportBridge = () => (isDesktopRuntime() ? window.electron?.connectionImport : undefined);

export function useConnectionImportBridge() {
    return useSyncExternalStore(subscribeDesktop, getImportBridge, () => undefined);
}
