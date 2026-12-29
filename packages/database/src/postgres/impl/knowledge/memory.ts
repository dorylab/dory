import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { MemoryDocument, MemoryScope, MemoryVersion } from '@dory/shared/types/knowledge-memory';
import { isPluginConnection } from '@getdory/app-protocol';
import { and, desc, eq, exists, isNull, lte, sql } from 'drizzle-orm';

import {
    connections,
    knowledgeAppSources,
    knowledgeMemories as documents,
    knowledgeMemoryClaims as claims,
    knowledgeMemoryVersions as versions,
    knowledgeModelSources as links,
    knowledgeModels as models,
    type MemoryOrigin,
} from '../../schemas';
import { memoryHistory, type MemoryHistoryInput } from '../audit/query';
import type { QueryDatabase } from '../sql-console/save-queries';
import { validateKnowledgeSource } from './validation';

export type { MemoryHistoryRow } from '../audit/query';

type Edit = MemoryScope & {
    expectedRevision: number | null;
    contentText: string;
    requestId: string;
    origin: MemoryOrigin;
    personalRevision?: number;
    restoreRevision?: number;
};
type Claim = MemoryScope & { key: string; expiresAt: Date };
type Reader = Pick<QueryDatabase, 'select'>;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function conflict(): never {
    throw new DatabaseError('Memory changed. Review the latest version.', 409);
}

// All lookups resolve by authenticated scope. A memory ID is never an access credential.
function owner(input: MemoryScope) {
    return and(
        eq(documents.organizationId, input.organizationId),
        eq(documents.connectionId, input.connectionId),
        input.knowledgeModelId == null ? eq(documents.userId, input.userId) : eq(documents.knowledgeModelId, input.knowledgeModelId),
    );
}

function source(db: Reader, { organizationId, connectionId }: MemoryScope) {
    const table = isPluginConnection(connectionId) ? knowledgeAppSources : connections;
    return db
        .select({ id: table.id })
        .from(table)
        .where(and(eq(table.organizationId, organizationId), eq(table.id, connectionId), table === connections ? isNull(connections.deletedAt) : undefined));
}

// Unlinking a connection hides the team's document, including older revisions.
// Deleting the model or the physical source removes it with its versions.
function binding(db: Reader, { organizationId, connectionId, knowledgeModelId }: MemoryScope & { knowledgeModelId: string }) {
    return db
        .select({ id: models.id })
        .from(models)
        .innerJoin(links, eq(links.knowledgeModelId, models.id))
        .where(and(eq(models.organizationId, organizationId), eq(models.id, knowledgeModelId), eq(links.connectionId, connectionId)));
}

function visible(db: Reader, input: MemoryScope) {
    const { knowledgeModelId } = input;
    return and(owner(input), exists(source(db, input)), knowledgeModelId == null ? undefined : exists(binding(db, { ...input, knowledgeModelId })));
}

async function lockScope(tx: Reader, input: MemoryScope) {
    const { knowledgeModelId } = input;
    const [connection] = await source(tx, input).for('share');
    if (!connection || (knowledgeModelId != null && !(await binding(tx, { ...input, knowledgeModelId }).for('share')).length)) {
        throw new DatabaseError('Memory data source unavailable.', 404);
    }
}

const documentFields = {
    id: documents.id,
    connectionId: documents.connectionId,
    knowledgeModelId: documents.knowledgeModelId,
    revision: versions.revision,
    contentText: versions.contentText,
};

export class KnowledgeMemoryStore {
    constructor(private readonly db: QueryDatabase) {}

    async read(input: MemoryScope & { revision?: number }): Promise<MemoryDocument | null> {
        const [document] = await this.db
            .select(documentFields)
            .from(documents)
            .innerJoin(versions, and(eq(versions.memoryId, documents.id), eq(versions.revision, input.revision ?? documents.revision)))
            .where(visible(this.db, input));
        return document ?? null;
    }

    async versions(input: MemoryScope): Promise<MemoryVersion[]> {
        return this.db
            .select({ revision: versions.revision, origin: versions.origin, createdBy: versions.createdBy, createdAt: versions.createdAt })
            .from(documents)
            .innerJoin(versions, eq(versions.memoryId, documents.id))
            .where(visible(this.db, input))
            .orderBy(desc(versions.revision));
    }

    async save(input: Edit): Promise<MemoryDocument> {
        const { organizationId, userId, connectionId, knowledgeModelId = null, expectedRevision, requestId, origin, personalRevision, restoreRevision } = input;
        if (!requestId.trim() || !userId || !connectionId || !organizationId) throw new DatabaseError('Missing memory scope or request ID.', 400);
        if (requestId.includes('\0') || input.contentText.includes('\0')) throw new DatabaseError('Invalid memory text or request ID.', 400);
        if ((origin === 'publish' && (knowledgeModelId == null || !personalRevision)) || (origin === 'restore' && !restoreRevision))
            throw new DatabaseError('Missing source revision.', 400);
        if (knowledgeModelId != null && origin !== 'publish' && origin !== 'restore') throw new DatabaseError('Review the team update before publishing.', 403);
        const fingerprint = digest(JSON.stringify([origin, expectedRevision, input.contentText, personalRevision, restoreRevision]));

        return this.db.transaction(async tx => {
            await lockScope(tx, input);
            const fields = { organizationId, connectionId, knowledgeModelId, userId: knowledgeModelId == null ? userId : null };
            // The unique owner index arbitrates concurrent first saves, including
            // when both tabs present an initial null revision.
            const [created] =
                expectedRevision === null
                    ? await tx
                          .insert(documents)
                          .values({ ...fields, revision: 1 })
                          .onConflictDoNothing()
                          .returning({ id: documents.id })
                    : [];
            const [document] = await tx.select({ id: documents.id, revision: documents.revision }).from(documents).where(owner(input)).for('update');
            if (!document) conflict();
            const memoryId = document.id;
            if (!created) {
                const [prior] = await tx
                    .select({ revision: versions.revision, contentText: versions.contentText, fingerprint: versions.fingerprint })
                    .from(versions)
                    .where(and(eq(versions.memoryId, memoryId), eq(versions.createdBy, userId), eq(versions.requestId, requestId)));
                if (prior) {
                    if (prior.fingerprint !== fingerprint) conflict();
                    return { id: memoryId, connectionId, knowledgeModelId, revision: prior.revision, contentText: prior.contentText };
                }
                if (document.revision !== expectedRevision) conflict();
            }

            if (origin === 'publish') {
                const [personal] = await tx
                    .select({ revision: documents.revision })
                    .from(documents)
                    .where(owner({ ...input, knowledgeModelId: null }))
                    .for('share');
                if (!personal || personal.revision !== personalRevision) conflict();
            }
            let contentText = input.contentText;
            if (origin === 'restore') {
                const [previous] = await tx
                    .select({ contentText: versions.contentText })
                    .from(versions)
                    .where(and(eq(versions.memoryId, memoryId), eq(versions.revision, restoreRevision!)));
                if (!previous) conflict();
                contentText = previous.contentText;
            }
            if (created && !contentText.trim()) throw new DatabaseError('Enter a memory first.', 400);
            validateKnowledgeSource('MEMORY.md', contentText);
            const revision = created ? 1 : document.revision + 1;
            if (!created) await tx.update(documents).set({ revision }).where(eq(documents.id, memoryId));
            await tx.insert(versions).values({
                memoryId,
                revision,
                contentText,
                createdBy: userId,
                origin,
                requestId,
                fingerprint,
                restoredFrom: origin === 'restore' ? restoreRevision : null,
            });
            return { id: memoryId, connectionId, knowledgeModelId, revision, contentText };
        });
    }

    history(input: MemoryHistoryInput) {
        return memoryHistory(this.db, input);
    }

    claim(input: Claim): Promise<boolean> {
        return this.recordClaim(input, false);
    }

    async suppress(input: Claim): Promise<void> {
        await this.recordClaim(input, true);
    }

    private async recordClaim(input: Claim, suppress: boolean) {
        const { organizationId, userId, connectionId, key, expiresAt } = input;
        if (input.knowledgeModelId != null || !userId || !key.trim() || !(expiresAt.getTime() > Date.now())) return false;
        const keyHash = digest(key);
        return this.db.transaction(async tx => {
            await lockScope(tx, input);
            if (expiresAt.getTime() <= Date.now()) return false;
            await tx.delete(claims).where(lte(claims.expiresAt, sql`now()`));
            const [claimed] = await tx
                .insert(claims)
                .values({ organizationId, userId, connectionId, keyHash, expiresAt })
                .onConflictDoUpdate({
                    target: [claims.organizationId, claims.userId, claims.connectionId, claims.keyHash],
                    set: { expiresAt: sql`greatest(${claims.expiresAt}, excluded.expires_at)` },
                    setWhere: suppress ? undefined : lte(claims.expiresAt, sql`now()`),
                })
                .returning({ key: claims.keyHash });
            return !!claimed;
        });
    }
}
