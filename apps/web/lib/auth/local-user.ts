import { isDesktopRuntime } from '@dory/shared/runtime';
import { isAnonymousUser } from './anonymous-user';

export function isLocalUser(user: unknown) {
    return isDesktopRuntime() && isAnonymousUser(user);
}

export function requiresAccountForSavedQueries(user: unknown) {
    return !isDesktopRuntime() && isAnonymousUser(user);
}
