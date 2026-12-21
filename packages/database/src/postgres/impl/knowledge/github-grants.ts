import { and, eq, gt, inArray, isNull, lte } from 'drizzle-orm';
import { knowledgeConnectors as connectors, knowledgeConnectorSyncJobs as jobs, knowledgeGitHubGrants as grants } from '../../schemas';
import type { QueryDatabase } from '../sql-console/save-queries';

export class GitHubGrantStore {
    constructor(private readonly db: QueryDatabase) {}

    async storePicker(input: Omit<typeof grants.$inferInsert, 'connectorId'>) {
        await this.clearExpiredPickers();
        await this.db.insert(grants).values(input);
    }

    async clearExpiredPickers() {
        await this.db.delete(grants).where(and(isNull(grants.connectorId), lte(grants.pickerExpiresAt, new Date())));
    }

    async picker(id: string, modelId: string, userId: string, installationId: string) {
        const [row] = await this.db
            .select({ tokens: grants.tokensEncrypted })
            .from(grants)
            .where(
                and(
                    eq(grants.id, id),
                    eq(grants.knowledgeModelId, modelId),
                    eq(grants.userId, userId),
                    eq(grants.installationId, installationId),
                    isNull(grants.connectorId),
                    gt(grants.pickerExpiresAt, new Date()),
                ),
            );
        if (!row) throw new Error('GitHub authorization expired. Connect GitHub again.');
        return row.tokens;
    }

    async reconnect(input: {
        connectorId: string;
        revision: number;
        organizationId: string;
        knowledgeModelId: string;
        userId: string;
        grantId: string;
        installationId: string;
        repositoryId: string;
        repositoryFullName: string;
        defaultBranch: string;
    }) {
        return this.db.transaction(async tx => {
            const [connector] = await tx
                .update(connectors)
                .set({
                    installationId: input.installationId,
                    repositoryFullName: input.repositoryFullName,
                    defaultBranch: input.defaultBranch,
                    configRevision: input.revision + 1,
                    status: 'pending',
                    lastError: null,
                    lastCommitSha: null,
                })
                .where(
                    and(
                        eq(connectors.id, input.connectorId),
                        eq(connectors.organizationId, input.organizationId),
                        eq(connectors.knowledgeModelId, input.knowledgeModelId),
                        eq(connectors.createdBy, input.userId),
                        eq(connectors.provider, 'github'),
                        eq(connectors.repositoryId, input.repositoryId),
                        eq(connectors.configRevision, input.revision),
                    ),
                )
                .returning({ id: connectors.id });
            if (!connector) throw new Error('Connector selection changed or is unavailable. Reopen the picker.');
            await tx.delete(grants).where(and(eq(grants.connectorId, connector.id), eq(grants.userId, input.userId)));
            const [linked] = await tx
                .update(grants)
                .set({ connectorId: connector.id })
                .where(
                    and(
                        eq(grants.id, input.grantId),
                        eq(grants.knowledgeModelId, input.knowledgeModelId),
                        eq(grants.userId, input.userId),
                        eq(grants.installationId, input.installationId),
                        isNull(grants.connectorId),
                        gt(grants.pickerExpiresAt, new Date()),
                    ),
                )
                .returning({ id: grants.id });
            if (!linked) throw new Error('GitHub connection session expired.');
            await tx
                .update(jobs)
                .set({ status: 'failed', leaseToken: null, error: 'GitHub authorization changed.' })
                .where(and(eq(jobs.connectorId, connector.id), inArray(jobs.status, ['queued', 'running'])));
            await tx.insert(jobs).values({ connectorId: connector.id, requestedBy: input.userId });
            return connector;
        });
    }

    // GitHub rotates refresh tokens. Serialize refreshes across concurrent edit and sync operations.
    async connectorAccess(connectorId: string, resolve: (encrypted: string) => Promise<{ token: string; replacement?: string }>) {
        return this.db.transaction(async tx => {
            const [row] = await tx.select().from(grants).where(eq(grants.connectorId, connectorId)).for('update');
            if (!row) return null;
            const { token, replacement } = await resolve(row.tokensEncrypted);
            if (replacement) await tx.update(grants).set({ tokensEncrypted: replacement }).where(eq(grants.id, row.id));
            return token;
        });
    }
}
