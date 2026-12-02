import type { PostgresDBClient } from '@dory/shared';
import { and, eq, isNull, notExists } from 'drizzle-orm';

import { connectionIdentities, connections, demoInstallations, knowledgeModels, organizations } from '../../schemas';
import { PostgresKnowledgeRepository } from '../knowledge';

export type DemoDataset = {
    version: number;
    path: string;
    name: string;
    description: string;
    knowledgeName: string;
    analysisRules: string;
    documents: { fileName: string; contentText: string }[];
    queries: { title: string; question: string; sql: string; documents: string[] }[];
};

function availableName(base: string, rows: { name: string }[]) {
    const names = new Set(rows.map(row => row.name));
    let name = base;
    for (let i = 2; names.has(name); i++) name = `${base} (${i})`;
    return name;
}

export function organizationsMissingDemo(db: PostgresDBClient, version: number) {
    return db
        .select({ id: organizations.id, ownerUserId: organizations.ownerUserId })
        .from(organizations)
        .where(
            notExists(
                db
                    .select({ version: demoInstallations.version })
                    .from(demoInstallations)
                    .where(and(eq(demoInstallations.organizationId, organizations.id), eq(demoInstallations.version, version))),
            ),
        );
}

export async function installDemoDataset(db: PostgresDBClient, organizationId: string, userId: string, dataset: DemoDataset) {
    return db.transaction(async tx => {
        // The unique claim and all assets commit together. Keep the receipt even if a user deletes or renames an asset.
        const [claim] = await tx.insert(demoInstallations).values({ organizationId, version: dataset.version }).onConflictDoNothing().returning();
        if (!claim) return 'exists' as const;

        const connectionNames = await tx
            .select({ name: connections.name })
            .from(connections)
            .where(and(eq(connections.organizationId, organizationId), isNull(connections.deletedAt)));
        const [connection] = await tx
            .insert(connections)
            .values({
                organizationId,
                createdByUserId: userId,
                type: 'duckdb',
                engine: 'duckdb',
                status: 'ready',
                name: availableName(dataset.name, connectionNames),
                description: dataset.description,
                path: dataset.path,
            })
            .returning({ id: connections.id });
        const connectionId = connection!.id;
        await tx.insert(connectionIdentities).values({ organizationId, connectionId, createdByUserId: userId, name: 'Default', username: 'duckdb', isDefault: true });

        const knowledge = new PostgresKnowledgeRepository();
        await knowledge.init(tx);
        const modelNames = await tx.select({ name: knowledgeModels.name }).from(knowledgeModels).where(eq(knowledgeModels.organizationId, organizationId));
        const model = await knowledge.createModel({
            organizationId,
            name: availableName(dataset.knowledgeName, modelNames),
            analysisRules: dataset.analysisRules,
            description: dataset.description,
            connectionIds: [connectionId],
        });
        const documentIds = new Map<string, string>();
        for (const document of dataset.documents) {
            const source = await knowledge.createKnowledgeSource({ ...document, organizationId, knowledgeModelId: model.id, connectionId, createdBy: userId });
            documentIds.set(document.fileName, source.id);
        }
        for (const query of dataset.queries) {
            const knowledgeSourceIds = query.documents.map(fileName => {
                const id = documentIds.get(fileName);
                if (!id) throw new Error(`Missing demo knowledge document: ${fileName}`);
                return id;
            });
            await knowledge.createVerifiedQuery({
                organizationId,
                knowledgeModelId: model.id,
                sourceConnectionId: connectionId,
                title: query.title,
                sql: query.sql,
                question: query.question,
                knowledgeSourceIds,
                sourceType: 'seed',
                sourceId: dataset.path,
                createdBy: userId,
            });
        }
        return 'created' as const;
    });
}
