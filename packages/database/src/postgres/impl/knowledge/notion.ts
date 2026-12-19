import { and, eq, inArray, sql } from 'drizzle-orm';
import type { QueryDatabase } from '../sql-console/save-queries';
import { knowledgeConnectors as connectors, knowledgeConnectorSyncJobs as jobs, knowledgeModels, knowledgeNotionCredentials as credentials } from '../../schemas/knowledge';

const publicFields = {
    id: credentials.id,
    workspaceId: credentials.workspaceId,
    workspaceName: credentials.workspaceName,
    status: credentials.status,
    version: credentials.version,
};

async function supersedeJobs(tx: QueryDatabase, ids: string[], reason: string, requeue: boolean, requestedBy?: string) {
    if (!ids.length) return;
    await tx
        .update(jobs)
        .set({ status: 'failed', error: reason, leaseToken: null, updatedAt: new Date() })
        .where(and(inArray(jobs.connectorId, ids), inArray(jobs.status, ['queued', 'running'])));
    if (requeue) await tx.insert(jobs).values(ids.map(connectorId => ({ connectorId, requestedBy })));
}

export class NotionKnowledgeStore {
    constructor(private readonly db: QueryDatabase) {}

    listCredentials(organizationId: string) {
        return this.db.select(publicFields).from(credentials).where(eq(credentials.organizationId, organizationId));
    }

    async getCredential(organizationId: string, id: string) {
        const [credential] = await this.db
            .select()
            .from(credentials)
            .where(and(eq(credentials.id, id), eq(credentials.organizationId, organizationId)));
        if (!credential) throw new Error('Notion credential unavailable.');
        return credential;
    }

    async saveCredential(input: { organizationId: string; workspaceId: string; workspaceName: string; tokenEncrypted: string; replacement?: { id: string; version: number } }) {
        const { replacement, ...values } = input;
        return this.db.transaction(async tx => {
            if (!replacement) {
                const [created] = await tx.insert(credentials).values(values).onConflictDoNothing().returning(publicFields);
                if (!created) throw new Error('Select the existing Notion workspace to update its token.');
                return created;
            }
            const [saved] = await tx
                .update(credentials)
                .set({ ...values, status: 'active', version: sql`${credentials.version} + 1`, updatedAt: new Date() })
                .where(
                    and(
                        eq(credentials.id, replacement.id),
                        eq(credentials.organizationId, input.organizationId),
                        eq(credentials.workspaceId, input.workspaceId),
                        eq(credentials.version, replacement.version),
                    ),
                )
                .returning(publicFields);
            if (!saved) throw new Error('Notion workspace mismatch or token changed. Reopen the connection.');
            const affected = await tx
                .update(connectors)
                .set({
                    displayName: input.workspaceName,
                    status: 'pending',
                    nextSyncAt: new Date(Date.now() + 3600_000),
                    lastError: null,
                    configRevision: sql`${connectors.configRevision} + 1`,
                })
                .where(and(eq(connectors.organizationId, input.organizationId), eq(connectors.notionCredentialId, saved.id)))
                .returning({ id: connectors.id });
            await supersedeJobs(
                tx,
                affected.map(c => c.id),
                'Notion token changed.',
                true,
            );
            return saved;
        });
    }

    async invalidateCredential(organizationId: string, id: string, version: number) {
        return this.db.transaction(async tx => {
            const [invalidated] = await tx
                .update(credentials)
                .set({ status: 'invalid', updatedAt: new Date() })
                .where(and(eq(credentials.organizationId, organizationId), eq(credentials.id, id), eq(credentials.version, version), eq(credentials.status, 'active')))
                .returning({ id: credentials.id });
            if (!invalidated) return;
            const lastError = 'Update the Notion integration token to resume synchronization.';
            const affected = await tx
                .update(connectors)
                .set({ status: 'disabled', lastError, configRevision: sql`${connectors.configRevision} + 1` })
                .where(and(eq(connectors.organizationId, organizationId), eq(connectors.notionCredentialId, id)))
                .returning({ id: connectors.id });
            await supersedeJobs(
                tx,
                affected.map(c => c.id),
                lastError,
                false,
            );
        });
    }

    async saveSelection(input: {
        organizationId: string;
        knowledgeModelId: string;
        userId: string;
        credentialId: string;
        credentialVersion: number;
        pageIds: string[];
        editing?: { id: string; revision: number };
    }) {
        const { organizationId, knowledgeModelId, userId, credentialId, editing } = input;
        const notionPageIds = [...new Set(input.pageIds)];
        if (!notionPageIds.length) throw new Error('Select a Notion page.');
        return this.db.transaction(async tx => {
            // Lock the validated credential first, matching the order used by token rotation.
            const [credential] = await tx
                .select(publicFields)
                .from(credentials)
                .where(
                    and(
                        eq(credentials.id, credentialId),
                        eq(credentials.organizationId, organizationId),
                        eq(credentials.status, 'active'),
                        eq(credentials.version, input.credentialVersion),
                    ),
                )
                .for('share');
            if (!credential) throw new Error('Notion credential unavailable.');
            const [model] = await tx
                .select({ id: knowledgeModels.id })
                .from(knowledgeModels)
                .where(and(eq(knowledgeModels.id, knowledgeModelId), eq(knowledgeModels.organizationId, organizationId)));
            if (!model) throw new Error('Knowledge model unavailable.');
            const values = { nextSyncAt: new Date(Date.now() + 3600_000), notionPageIds, displayName: credential.workspaceName, lastError: null, status: 'pending' as const };
            const [connector] = editing
                ? await tx
                      .update(connectors)
                      .set({ ...values, configRevision: sql`${connectors.configRevision} + 1` })
                      .where(
                          and(
                              eq(connectors.id, editing.id),
                              eq(connectors.organizationId, organizationId),
                              eq(connectors.knowledgeModelId, knowledgeModelId),
                              eq(connectors.provider, 'notion'),
                              eq(connectors.notionCredentialId, credentialId),
                              eq(connectors.configRevision, editing.revision),
                          ),
                      )
                      .returning({ id: connectors.id })
                : await tx
                      .insert(connectors)
                      .values({
                          ...values,
                          organizationId,
                          knowledgeModelId,
                          createdBy: userId,
                          provider: 'notion',
                          notionCredentialId: credentialId,
                      })
                      .onConflictDoNothing()
                      .returning({ id: connectors.id });
            if (!connector)
                throw new Error(
                    editing ? 'Connector selection changed or is unavailable. Reopen the picker.' : 'This Notion workspace is already connected. Edit its selection instead.',
                );
            await supersedeJobs(tx, [connector.id], 'Notion selection changed.', true, userId);
            return connector;
        });
    }
}
