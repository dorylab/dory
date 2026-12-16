// Route handlers can belong to distinct Next bundles in a single-instance App Host.
// Keep only cancellation handles here, never a request body or credentials.
type Activity = { appId: string; organizationId: string; connectionId: string; userId: string; services: string[]; controller: AbortController };
const registry = process as typeof process & { doryBackendCalls?: Set<Activity> };
const calls = (registry.doryBackendCalls ??= new Set<Activity>());
export function bindCall(activity: Activity) {
    calls.add(activity);
    return () => calls.delete(activity);
}
export function abortCalls(appId: string, filter: { organizationId?: string; userId?: string; connectionId?: string; service?: string } = {}) {
    for (const call of calls) {
        if (
            call.appId !== appId ||
            (filter.organizationId && call.organizationId !== filter.organizationId) ||
            (filter.userId && call.userId !== filter.userId) ||
            (filter.connectionId && call.connectionId !== filter.connectionId) ||
            (filter.service && !call.services.includes(filter.service))
        )
            continue;
        call.controller.abort();
    }
}
