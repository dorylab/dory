import { isDesktopRuntime } from '@dory/shared/runtime';

export function signedOutPath() {
    return isDesktopRuntime() ? '/welcome' : '/sign-in';
}
