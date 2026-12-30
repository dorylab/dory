import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { isDesktopAgentRuntime } from '@dory/shared/runtime';
import { desktopSessionBinding, getDesktopAuthSnapshotPath, readDesktopAuthSnapshot } from '../../auth/desktop-auth-snapshot';
import { desktopWorkspaceAccess } from '../authz/desktop-workspace';

const grant = z.strictObject({
    userId: z.string().min(1),
    organizationId: z.string().min(1),
    connectionId: z.string().startsWith('app_'),
    appId: z.string().min(1),
    configVersion: z.int().positive(),
});
const grants = z.array(grant);

// The desktop owner opts in locally. No renderer, plugin or HTTP request can create a grant.
// Capture only the binding digest, never the request or its cookies, for long-running batches.
export function desktopGuestTaskGuard(headers: Headers, target: z.infer<typeof grant>) {
    const binding = desktopSessionBinding(headers);
    return () => {
        if (!binding || !isDesktopAgentRuntime()) return false;
        const file = getDesktopAuthSnapshotPath();
        const snapshot = readDesktopAuthSnapshot();
        if (!file || !snapshot?.user.isAnonymous || snapshot.sessionBinding !== binding) return false;
        if (!desktopWorkspaceAccess(snapshot, target.organizationId, target.userId)) return false;
        try {
            const data = readFileSync(path.join(path.dirname(file), 'desktop-guest-plugin-writes.json'), 'utf8');
            return grants
                .parse(JSON.parse(data))
                .some(
                    item =>
                        item.userId === target.userId &&
                        item.organizationId === target.organizationId &&
                        item.connectionId === target.connectionId &&
                        item.appId === target.appId &&
                        item.configVersion === target.configVersion,
                );
        } catch {
            return false;
        }
    };
}
