import 'server-only';

import type { DBService } from '@dory/database';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { KnowledgeConnector } from '@dory/database/postgres/schemas';
import { refreshMaintenance } from './maintenance';
import { readNotionConnectorSnapshot, NotionApiError } from './notion-client';
import { withNotionAccess } from './notion-credentials';
import { requireBackgroundPermission } from './authz/background';
import { DriveGrantRevoked, readDriveSnapshot } from './google-drive';
import { connectorAccess } from './github-desktop';
import { readGitHubConnectorSnapshot } from './github-connector';
import { readLinearConnectorSnapshot, LinearApiError } from './linear-client';
import { withLinearAccess, linearConfigured } from './linear-credentials';

const runners = new WeakMap<DBService, KnowledgeConnectorSyncRunner>();

export class KnowledgeConnectorSyncRunner {
    private running?: Promise<void>;
    private wakeRequested = false;

    constructor(private readonly db: DBService) {}

    wake(defer?: (task: () => Promise<void>) => void) {
        this.wakeRequested = true;
        const active = (this.running ??= this.drain().catch(() => console.error('[knowledge-sync] Worker failed; it will retry on the next scan.')));
        // Keep request-triggered work alive after the response on serverless hosts.
        defer?.(() => active);
    }

    private readSnapshot(connector: KnowledgeConnector) {
        switch (connector.provider) {
            case 'notion':
                if (!connector.notionCredentialId) throw new Error('Notion credential unavailable.');
                return withNotionAccess(this.db, connector.organizationId, connector.notionCredentialId, token => readNotionConnectorSnapshot(token, connector.notionPageIds));
            case 'linear':
                if (!linearConfigured() || !connector.credentialId) throw new Error('Linear is not configured or unavailable in this runtime.');
                return withLinearAccess(this.db, connector.organizationId, connector.credentialId, token => readLinearConnectorSnapshot(token, connector.projectIds));
            case 'drive':
                return readDriveSnapshot(connector.driveRefreshTokenEncrypted!, connector.driveFolderId!, connector.syncSelection);
            case 'github':
                return connectorAccess(this.db, connector).then(options => readGitHubConnectorSnapshot(connector, options));
            case 'local':
                throw new Error('Sync this folder from the device that selected it.');
        }
    }

    private async drain() {
        try {
            do {
                this.wakeRequested = false;
                for (;;) {
                    const job = await this.db.knowledge.claimConnectorSyncJob();
                    if (!job) break;
                    const heartbeat = setInterval(() => {
                        void this.db.knowledge.heartbeatConnectorSyncJob(job.id, job.connectorId, job.leaseToken!).catch(() => undefined);
                    }, 30_000);
                    heartbeat.unref?.();
                    try {
                        const connector = await this.db.knowledge.getConnectorById(job.connectorId);
                        const checkPermission = () =>
                            requireBackgroundPermission(
                                this.db,
                                connector.organizationId,
                                job.requestedBy ?? connector.driveAuthorizedBy ?? connector.createdBy,
                                connector.provider === 'notion' ? 'knowledge.manage' : 'knowledge.write',
                            );
                        await checkPermission();
                        const snapshot = await this.readSnapshot(connector);
                        await checkPermission();
                        await this.db.knowledge.applyConnectorSnapshot({
                            connectorId: connector.id,
                            configRevision: job.configRevision,
                            jobId: job.id,
                            leaseToken: job.leaseToken!,
                            ...snapshot,
                        });
                        await this.db.knowledge.finishConnectorSyncJob({ jobId: job.id, connectorId: connector.id, leaseToken: job.leaseToken! });
                    } catch (error) {
                        const message = error instanceof Error ? error.message : 'Knowledge synchronization failed.';
                        const retryAt =
                            (error instanceof LinearApiError || error instanceof NotionApiError) && error.retryable && job.attempts < 5
                                ? new Date(Math.max(Date.now() + Math.min(3600_000, 30_000 * 2 ** (job.attempts - 1)), error.retryAt?.getTime() ?? 0))
                                : undefined;
                        await this.db.knowledge.finishConnectorSyncJob({
                            jobId: job.id,
                            connectorId: job.connectorId,
                            leaseToken: job.leaseToken!,
                            error: message,
                            retryAt,
                            authorizationRevoked: error instanceof DriveGrantRevoked,
                        });
                    } finally {
                        clearInterval(heartbeat);
                    }
                }
            } while (this.wakeRequested);
        } finally {
            this.running = undefined;
            refreshMaintenance('knowledge');
        }
    }
}

export function getKnowledgeConnectorSyncRunner(db: DBService) {
    let runner = runners.get(db);
    if (!runner) {
        runner = new KnowledgeConnectorSyncRunner(db);
        runners.set(db, runner);
    }
    return runner;
}

type GitHubWebhookPayload = {
    action?: string;
    ref?: string;
    after?: string;
    installation?: { id?: number };
    repository?: { id?: number; default_branch?: string };
    repositories_removed?: Array<{ id: number }>;
};

export async function handleGitHubConnectorWebhook(db: DBService, event: string, payload: GitHubWebhookPayload) {
    if (isDesktopRuntime()) return;
    const installationId = payload.installation?.id ? String(payload.installation.id) : '';
    if (!installationId) return;
    if (event === 'installation' && payload.action === 'deleted') {
        await db.knowledge.disableConnectors({ installationId });
        return;
    }
    if (event === 'installation_repositories' && payload.action === 'removed') {
        const ids = payload.repositories_removed?.map(repository => String(repository.id)) ?? [];
        if (ids.length) await db.knowledge.disableConnectors({ installationId, repositoryIds: ids });
        return;
    }
    if (event !== 'push' || !payload.repository?.id || !payload.repository.default_branch) return;
    if (payload.ref !== `refs/heads/${payload.repository.default_branch}`) return;
    const connectors = await db.knowledge.findConnectorsByGitHubRepository({ installationId, repositoryId: String(payload.repository.id) });
    for (const connector of connectors.filter(item => item.status !== 'disabled' && item.defaultBranch === payload.repository?.default_branch)) {
        await db.knowledge.queueConnectorSync({ connectorId: connector.id, targetSha: payload.after });
    }
    if (connectors.length) getKnowledgeConnectorSyncRunner(db).wake();
}
