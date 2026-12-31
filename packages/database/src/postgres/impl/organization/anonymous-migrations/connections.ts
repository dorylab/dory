import { and, eq, inArray, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { schema } from '@dory/database/schema';
import type { AnonymousOwnershipMigration } from './types';

const tables = ['connections', 'connectionIdentities', 'tabs', 'syncOperations', 'knowledgeMemories', 'knowledgeObjectBindings', 'knowledgeObjectMemories', 'knowledgeCandidates'];

function buildImportedConnectionName(baseName: string, occupiedNames: Set<string>) {
    const normalizedBaseName = baseName.trim() || 'Imported connection';
    let candidate = normalizedBaseName;
    let counter = 2;

    while (occupiedNames.has(candidate)) {
        candidate = `${normalizedBaseName} (${counter})`;
        counter += 1;
    }

    occupiedNames.add(candidate);
    return candidate;
}

export const connectionsAnonymousOwnershipMigration: AnonymousOwnershipMigration = {
    id: 'connections',
    tables,
    async migrate(tx, params) {
        const sourceConnections = await tx
            .select({
                id: schema.connections.id,
                name: schema.connections.name,
            })
            .from(schema.connections)
            .where(and(eq(schema.connections.organizationId, params.sourceOrganizationId), isNull(schema.connections.deletedAt)));

        const renamedConnections: Array<{
            id: string;
            from: string;
            to: string;
        }> = [];

        if (params.sourceOrganizationId !== params.targetOrganizationId) {
            const targetConnections = await tx
                .select({
                    id: schema.connections.id,
                    name: schema.connections.name,
                })
                .from(schema.connections)
                .where(and(eq(schema.connections.organizationId, params.targetOrganizationId), isNull(schema.connections.deletedAt)));

            const occupiedConnectionNames = new Set(targetConnections.map(connection => connection.name));
            for (const sourceConnection of sourceConnections) {
                if (!occupiedConnectionNames.has(sourceConnection.name)) {
                    occupiedConnectionNames.add(sourceConnection.name);
                    continue;
                }

                const renamedConnection = buildImportedConnectionName(sourceConnection.name, occupiedConnectionNames);
                await tx
                    .update(schema.connections)
                    .set({
                        name: renamedConnection,
                        updatedAt: new Date(),
                    })
                    .where(eq(schema.connections.id, sourceConnection.id));

                renamedConnections.push({
                    id: sourceConnection.id,
                    from: sourceConnection.name,
                    to: renamedConnection,
                });
            }
        }

        const connectionIds = sourceConnections.map(connection => connection.id);

        // Never broaden a model-scoped suggestion during a guest upgrade. Only
        // an unbound suggestion can move with its connection between workspaces.
        const candidate = schema.knowledgeCandidates;
        const existingCandidate = alias(candidate, 'destination_candidate');
        const sameWorkspace = params.sourceOrganizationId === params.targetOrganizationId;
        const movedCandidates = await tx
            .update(candidate)
            .set({ organizationId: params.targetOrganizationId, userId: params.newUserId })
            .where(
                and(
                    eq(candidate.organizationId, params.sourceOrganizationId),
                    eq(candidate.userId, params.anonymousUserId),
                    or(
                        and(
                            inArray(candidate.connectionId, connectionIds),
                            sameWorkspace ? undefined : and(isNull(candidate.knowledgeModelId), isNull(candidate.sourceModelId), isNull(candidate.receipt)),
                        ),
                        sameWorkspace ? eq(candidate.kind, 'preference') : undefined,
                    ),
                    notExists(
                        tx
                            .select({ id: existingCandidate.id })
                            .from(existingCandidate)
                            .where(
                                and(
                                    eq(existingCandidate.organizationId, params.targetOrganizationId),
                                    eq(existingCandidate.userId, params.newUserId),
                                    or(
                                        and(eq(existingCandidate.preferenceKey, candidate.preferenceKey), eq(existingCandidate.status, 'applied')),
                                        and(
                                            eq(existingCandidate.ruleHash, candidate.ruleHash),
                                            eq(existingCandidate.connectionId, candidate.connectionId),
                                            eq(existingCandidate.objectTarget, candidate.objectTarget),
                                            sql`${existingCandidate.knowledgeModelId} IS NOT DISTINCT FROM ${candidate.knowledgeModelId}`,
                                        ),
                                    ),
                                ),
                            ),
                    ),
                ),
            )
            .returning({ id: candidate.id });

        let connectionsMoved = 0;
        if (params.sourceOrganizationId !== params.targetOrganizationId && connectionIds.length > 0) {
            const movedConnections = await tx
                .update(schema.connections)
                .set({
                    organizationId: params.targetOrganizationId,
                    createdByUserId: params.newUserId,
                    updatedAt: new Date(),
                })
                .where(eq(schema.connections.organizationId, params.sourceOrganizationId))
                .returning({ id: schema.connections.id });

            connectionsMoved = movedConnections.length;
        } else if (connectionIds.length > 0) {
            await tx
                .update(schema.connections)
                .set({
                    createdByUserId: params.newUserId,
                    updatedAt: new Date(),
                })
                .where(eq(schema.connections.organizationId, params.sourceOrganizationId));
        }

        // Only the authenticated guest's private document follows a live native
        // connection. Team documents, plugin sources, authors and tokens stay put.
        let personalMemoriesMoved = 0;
        let objectMemoriesMoved = 0;
        if (connectionIds.length > 0) {
            const memories = schema.knowledgeMemories;
            const existing = tx
                .select({ id: memories.connectionId })
                .from(memories)
                .where(and(eq(memories.organizationId, params.targetOrganizationId), eq(memories.userId, params.newUserId)));
            const moved = await tx
                .update(memories)
                .set({ organizationId: params.targetOrganizationId, userId: params.newUserId })
                .where(
                    and(
                        eq(memories.organizationId, params.sourceOrganizationId),
                        eq(memories.userId, params.anonymousUserId),
                        inArray(memories.connectionId, connectionIds),
                        notInArray(memories.connectionId, existing),
                    ),
                )
                .returning({ id: memories.id });
            personalMemoriesMoved = moved.length;

            // Knowledge bases stay with their workspace. Never turn a scoped
            // rule into a general one when a connection changes organizations.
            const rules = schema.knowledgeObjectMemories;
            const destination = alias(rules, 'destination_rule');
            const duplicates = tx
                .select({ id: destination.id })
                .from(destination)
                .where(
                    and(
                        eq(destination.organizationId, params.targetOrganizationId),
                        eq(destination.userId, params.newUserId),
                        eq(destination.visibility, 'personal'),
                        eq(destination.connectionId, rules.connectionId),
                        eq(destination.objectTarget, rules.objectTarget),
                        sql`${destination.knowledgeModelId} IS NOT DISTINCT FROM ${rules.knowledgeModelId}`,
                        eq(destination.ruleHash, rules.ruleHash),
                    ),
                );
            const transferred = await tx
                .update(rules)
                .set({ organizationId: params.targetOrganizationId, userId: params.newUserId, updatedAt: rules.updatedAt })
                .where(
                    and(
                        eq(rules.organizationId, params.sourceOrganizationId),
                        eq(rules.userId, params.anonymousUserId),
                        eq(rules.visibility, 'personal'),
                        inArray(rules.connectionId, connectionIds),
                        params.sourceOrganizationId === params.targetOrganizationId ? undefined : isNull(rules.knowledgeModelId),
                        notExists(duplicates),
                    ),
                )
                .returning({ id: rules.id });
            objectMemoriesMoved = transferred.length;
            // A binding is meaningful only in its original knowledge base. Keep
            // the destination user's existing entries (including removals).
            if (params.sourceOrganizationId === params.targetOrganizationId) {
                const entries = schema.knowledgeObjectBindings;
                const existing = alias(entries, 'destination_entry');
                await tx
                    .update(entries)
                    .set({ userId: params.newUserId })
                    .where(
                        and(
                            eq(entries.organizationId, params.sourceOrganizationId),
                            eq(entries.userId, params.anonymousUserId),
                            inArray(entries.connectionId, connectionIds),
                            notExists(
                                tx
                                    .select({ id: existing.id })
                                    .from(existing)
                                    .where(
                                        and(
                                            eq(existing.organizationId, params.targetOrganizationId),
                                            eq(existing.userId, params.newUserId),
                                            eq(existing.knowledgeModelId, entries.knowledgeModelId),
                                            eq(existing.connectionId, entries.connectionId),
                                            eq(existing.objectTarget, entries.objectTarget),
                                        ),
                                    ),
                            ),
                        ),
                    );
            }
        }

        const sourceIdentities =
            connectionIds.length > 0
                ? await tx.select({ id: schema.connectionIdentities.id }).from(schema.connectionIdentities).where(inArray(schema.connectionIdentities.connectionId, connectionIds))
                : [];

        const identityIds = sourceIdentities.map(identity => identity.id);

        let connectionIdentitiesMoved = 0;
        if (params.sourceOrganizationId !== params.targetOrganizationId && connectionIds.length > 0) {
            const movedIdentities = await tx
                .update(schema.connectionIdentities)
                .set({
                    organizationId: params.targetOrganizationId,
                    createdByUserId: params.newUserId,
                    updatedAt: new Date(),
                })
                .where(inArray(schema.connectionIdentities.connectionId, connectionIds))
                .returning({ id: schema.connectionIdentities.id });

            connectionIdentitiesMoved = movedIdentities.length;
        } else if (connectionIds.length > 0) {
            await tx
                .update(schema.connectionIdentities)
                .set({
                    createdByUserId: params.newUserId,
                    updatedAt: new Date(),
                })
                .where(eq(schema.connectionIdentities.organizationId, params.sourceOrganizationId));
        }

        let tabsMoved = 0;
        if (connectionIds.length > 0) {
            const movedTabs = await tx
                .update(schema.tabs)
                .set({
                    userId: params.newUserId,
                    updatedAt: new Date(),
                })
                .where(and(eq(schema.tabs.userId, params.anonymousUserId), inArray(schema.tabs.connectionId, connectionIds)))
                .returning({ tabId: schema.tabs.tabId });

            tabsMoved = movedTabs.length;
        }

        let syncOperationsMoved = 0;
        if (params.sourceOrganizationId !== params.targetOrganizationId && (connectionIds.length > 0 || identityIds.length > 0)) {
            const syncConditions: any[] = [];
            if (connectionIds.length > 0) {
                syncConditions.push(and(eq(schema.syncOperations.entityType, 'connection'), inArray(schema.syncOperations.entityId, connectionIds)));
            }
            if (identityIds.length > 0) {
                syncConditions.push(and(eq(schema.syncOperations.entityType, 'connection_identity'), inArray(schema.syncOperations.entityId, identityIds)));
            }

            const movedSyncOperations = await tx
                .update(schema.syncOperations)
                .set({
                    organizationId: params.targetOrganizationId,
                    updatedAt: new Date(),
                })
                .where(and(eq(schema.syncOperations.organizationId, params.sourceOrganizationId), or(...syncConditions)))
                .returning({ id: schema.syncOperations.id });

            syncOperationsMoved = movedSyncOperations.length;
        }

        return {
            id: 'connections',
            tables,
            counts: {
                connectionsMoved,
                connectionIdentitiesMoved,
                personalMemoriesMoved,
                objectMemoriesMoved,
                candidatesMoved: movedCandidates.length,
                tabsMoved,
                syncOperationsMoved,
            },
            details: {
                renamedConnections,
            },
        };
    },
};
