import type { PostgresDBClient } from '@dory/shared';
import { and, eq, isNotNull, isNull, notExists, or } from 'drizzle-orm';

import {
    connectionIdentities,
    connections,
    demoInstallations,
    knowledgeFolders,
    knowledgeModels,
    knowledgeModelSources,
    knowledgeQueryMemberships,
    knowledgeSources,
    organizations,
} from '../../schemas';
import { PostgresKnowledgeRepository } from '../knowledge';

export type DemoDataset = {
    version: number;
    path: string;
    name: string;
    description: string;
    knowledgeName: string;
    analysisRules: string;
    documents: { sinceVersion?: number; fileName: string; contentText: string }[];
    queries: { sinceVersion?: number; title: string; question: string; sql: string; documents: string[] }[];
};

function availableName(base: string, rows: { name: string }[], extension = '') {
    const names = new Set(rows.map(row => row.name));
    let name = base + extension;
    for (let i = 2; names.has(name); i++) name = `${base} (${i})${extension}`;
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
        // Claim versions in order so fresh installs and upgrades cannot race to create
        // the base connection. Receipts survive deletion or renaming of the assets.
        const versions = Array.from({ length: dataset.version }, (_, i) => ({ organizationId, version: i + 1 }));
        const claims = await tx.insert(demoInstallations).values(versions).onConflictDoNothing().returning();
        if (!claims.some(row => row.version === dataset.version)) return 'exists' as const;
        const previousVersion = Math.min(...claims.map(row => row.version)) - 1;

        const knowledge = new PostgresKnowledgeRepository();
        await knowledge.init(tx);
        let connectionId: string;
        let modelId: string;
        if (previousVersion > 0) {
            // Resolve the original model from seed provenance, not editable display names.
            const [seed] = await tx
                .select({ connectionId: connections.id, modelId: knowledgeModelSources.knowledgeModelId })
                .from(connections)
                .innerJoin(knowledgeModelSources, eq(knowledgeModelSources.connectionId, connections.id))
                .innerJoin(knowledgeModels, eq(knowledgeModels.id, knowledgeModelSources.knowledgeModelId))
                .leftJoin(
                    knowledgeQueryMemberships,
                    and(
                        eq(knowledgeQueryMemberships.knowledgeModelId, knowledgeModelSources.knowledgeModelId),
                        eq(knowledgeQueryMemberships.sourceConnectionId, connections.id),
                        eq(knowledgeQueryMemberships.sourceType, 'seed'),
                        eq(knowledgeQueryMemberships.sourceId, dataset.path),
                    ),
                )
                .where(
                    and(
                        eq(connections.organizationId, organizationId),
                        eq(knowledgeModels.organizationId, organizationId),
                        eq(connections.type, 'duckdb'),
                        eq(connections.path, dataset.path),
                        isNull(connections.deletedAt),
                        // A user may have removed every original example query.
                        or(isNotNull(knowledgeQueryMemberships.id), eq(knowledgeModels.description, dataset.description)),
                    ),
                )
                .limit(1);
            if (!seed) return 'skipped' as const;
            ({ connectionId, modelId } = seed);
        } else {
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
            connectionId = connection!.id;
            await tx.insert(connectionIdentities).values({ organizationId, connectionId, createdByUserId: userId, name: 'Default', username: 'duckdb', isDefault: true });

            const modelNames = await tx.select({ name: knowledgeModels.name }).from(knowledgeModels).where(eq(knowledgeModels.organizationId, organizationId));
            const model = await knowledge.createModel({
                organizationId,
                name: availableName(dataset.knowledgeName, modelNames),
                analysisRules: dataset.analysisRules,
                description: dataset.description,
                connectionIds: [connectionId],
            });

            modelId = model.id;
        }
        const isNew = ({ sinceVersion = 1 }: { sinceVersion?: number }) => sinceVersion > previousVersion && sinceVersion <= dataset.version;
        const documentIds = new Map<string, string>();
        for (const document of dataset.documents.filter(isNew)) {
            let fileName = document.fileName;
            if (previousVersion > 0) {
                const files = await tx
                    .select({ name: knowledgeSources.fileName })
                    .from(knowledgeSources)
                    .where(and(eq(knowledgeSources.knowledgeModelId, modelId), isNull(knowledgeSources.folderId)));
                const folders = await tx
                    .select({ name: knowledgeFolders.name })
                    .from(knowledgeFolders)
                    .where(and(eq(knowledgeFolders.knowledgeModelId, modelId), isNull(knowledgeFolders.parentId)));
                const extension = fileName.match(/\.[^.]+$/)?.[0] ?? '';
                fileName = availableName(fileName.substring(0, fileName.length - extension.length), [...files, ...folders], extension);
            }
            const source = await knowledge.createKnowledgeSource({
                fileName,
                contentText: document.contentText,
                organizationId,
                knowledgeModelId: modelId,
                connectionId,
                createdBy: userId,
            });
            documentIds.set(document.fileName, source.id);
        }
        for (const query of dataset.queries.filter(isNew)) {
            const knowledgeSourceIds = query.documents.map(fileName => {
                const id = documentIds.get(fileName);
                if (!id) throw new Error(`Missing demo knowledge document: ${fileName}`);
                return id;
            });
            await knowledge.createVerifiedQuery({
                organizationId,
                knowledgeModelId: modelId,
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
