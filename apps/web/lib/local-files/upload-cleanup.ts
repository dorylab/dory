import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { DBService } from '@dory/database';
import { destroyDriverPool } from '@dory/drivers/core';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { uploadSnapshotPath } from '@/lib/connection/duckdb-paths';
import { sweepUploads } from './upload-staging';

export async function cleanUploads(db: DBService, deletedOrganizationId?: string) {
    if (!['web', 'docker'].includes(getRuntimeForServer() ?? 'web')) return;
    await sweepUploads(deletedOrganizationId);
    for (const row of await db.localFiles.deletedOrganizationUploads(deletedOrganizationId)) {
        const { organizationId, connectionId, revision } = row;
        try {
            // Only remove a verified upload's versions. Never remove the
            // organization's server files, other workspaces or a supplied path.
            const snapshot = uploadSnapshotPath(organizationId, connectionId, revision);
            if (row.path !== snapshot) continue;
            await destroyDriverPool(connectionId);
            const versions = path.dirname(path.dirname(snapshot));
            await rm(versions, { recursive: true, force: true, maxRetries: 3 });
            await db.connections.delete(organizationId, connectionId);
        } catch {
            console.warn('Pending deleted organization upload cleanup', connectionId);
        }
    }
}
