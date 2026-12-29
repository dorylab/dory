import { randomUUID } from 'node:crypto';
import type { PostgresDBClient } from '@dory/shared';
import type { KnowledgeInspection, SchemaEvidence } from '@dory/shared/types/knowledge-document-draft';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { and, asc, eq, gt, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { connections, knowledgeAppSources, knowledgeModels as models, knowledgeModelSources as links, knowledgeSources as docs } from '../../schemas';
import { authorizedKnowledgeModel } from './search';
import { lockDirectory, localDocument } from './directory';
import { amendSourceVersion, assertSourceLink } from './source-versions';

type Scope = { organizationId: string; knowledgeModelId: string; connectionId: string };
const day = 86_400_000;
const identity = (scope: Scope) =>
    and(
        eq(links.knowledgeModelId, scope.knowledgeModelId),
        eq(links.connectionId, scope.connectionId),
        sql`exists (select 1 from ${models} where ${models.id} = ${links.knowledgeModelId} and ${models.organizationId} = ${scope.organizationId})`,
    );
const now = sql`clock_timestamp()`;
const free = or(isNull(links.schemaLeaseExpiresAt), lte(links.schemaLeaseExpiresAt, now));
const selection = { knowledgeModelId: links.knowledgeModelId, connectionId: links.connectionId, organizationId: models.organizationId, userId: links.schemaScheduleUserId };

// Store the inspection on the binding, so removing a source cancels its checks and discards private metadata.
export class KnowledgeSchemaChecks {
    constructor(private readonly db: Pick<PostgresDBClient, 'select' | 'update' | 'transaction'>) {}

    // A check needs the authorized binding, not a count or listing of every document in this base.
    async source(scope: Scope, authorized?: string[] | null) {
        const [source] = await this.db
            .select({
                engine: sql<string>`coalesce(${connections.engine}, ${knowledgeAppSources.driverId})`,
                name: sql<string>`coalesce(${connections.name}, ${knowledgeAppSources.name})`,
            })
            .from(models)
            .innerJoin(links, eq(models.id, links.knowledgeModelId))
            .leftJoin(connections, eq(links.nativeConnectionId, connections.id))
            .leftJoin(knowledgeAppSources, eq(links.appConnectionId, knowledgeAppSources.id))
            .where(
                and(
                    eq(models.id, scope.knowledgeModelId),
                    eq(models.organizationId, scope.organizationId),
                    eq(links.connectionId, scope.connectionId),
                    authorizedKnowledgeModel(this.db, authorized),
                ),
            );
        return source ?? null;
    }

    async read(scope: Scope) {
        const [row] = await this.db.select().from(links).where(identity(scope));
        if (!row) throw new DatabaseError('Knowledge source unavailable.', 404);
        return row;
    }

    documents(scope: Scope) {
        return this.db
            .select({ id: docs.id, fileName: docs.fileName, revision: docs.currentRevision, evidence: docs.schemaEvidence })
            .from(docs)
            .where(
                and(
                    eq(docs.organizationId, scope.organizationId),
                    eq(docs.knowledgeModelId, scope.knowledgeModelId),
                    eq(docs.connectionId, scope.connectionId),
                    isNotNull(docs.schemaEvidence),
                ),
            );
    }

    async configure(scope: Scope, userId: string | null) {
        const [row] = await this.db
            .update(links)
            .set({
                schemaNextCheckAt: userId ? new Date() : null,
                schemaScheduleUserId: userId,
                schemaLeaseExpiresAt: null,
                schemaLeaseToken: null,
                schemaFailure: null,
            })
            .where(identity(scope))
            .returning({ id: links.knowledgeModelId });
        if (!row) throw new DatabaseError('Knowledge source unavailable.', 404);
    }

    async nextAt() {
        const [result] = await this.db
            .select({ at: sql<number | null>`extract(epoch from min(greatest(${links.schemaNextCheckAt},${links.schemaLeaseExpiresAt}))) * 1000` })
            .from(links)
            .where(isNotNull(links.schemaNextCheckAt));
        return result?.at == null ? null : Math.ceil(Number(result.at));
    }

    due() {
        return this.db
            .select(selection)
            .from(links)
            .innerJoin(models, eq(models.id, links.knowledgeModelId))
            .where(and(lte(links.schemaNextCheckAt, now), free))
            .orderBy(asc(links.schemaNextCheckAt))
            .limit(8);
    }

    stale(organizationId: string, connectionId: string, before: Date) {
        return this.db
            .select(selection)
            .from(links)
            .innerJoin(models, eq(models.id, links.knowledgeModelId))
            .where(and(eq(models.organizationId, organizationId), eq(links.connectionId, connectionId), free, or(isNull(links.schemaCheckedAt), lt(links.schemaCheckedAt, before))))
            .limit(8);
    }

    // Conditional UPDATE rechecks the row after any concurrent writer. The lease also fences stale completions.
    async claim(scope: Scope, options: { scheduledBy?: string; before?: Date }) {
        const token = randomUUID();
        const [row] = await this.db
            .update(links)
            .set({ schemaLeaseToken: token, schemaLeaseExpiresAt: sql`clock_timestamp()+interval '120 seconds'` })
            .where(
                and(
                    identity(scope),
                    free,
                    options.scheduledBy ? and(eq(links.schemaScheduleUserId, options.scheduledBy), lte(links.schemaNextCheckAt, now)) : undefined,
                    options.before ? or(isNull(links.schemaCheckedAt), lt(links.schemaCheckedAt, options.before)) : undefined,
                ),
            )
            .returning();
        return row ? { token, previous: row.schemaInspection, scheduledBy: row.schemaScheduleUserId } : null;
    }

    async finish(scope: Scope, token: string, result: KnowledgeInspection | 'unavailable' | 'paused', actor?: string) {
        const failure = typeof result === 'string' ? result : null;
        const next = failure === 'paused' ? null : new Date(Date.now() + (failure ? 5 * 60_000 : day));
        const [row] = await this.db
            .update(links)
            .set({
                schemaInspection: typeof result === 'string' ? undefined : result,
                schemaFailure: failure,
                schemaCheckedAt: new Date(),
                schemaLeaseToken: null,
                schemaLeaseExpiresAt: null,
                schemaNextCheckAt: sql`case
                when ${links.schemaScheduleUserId} is null then null
                when ${links.schemaScheduleUserId} <> ${actor ?? null} then ${links.schemaNextCheckAt}
                else ${next?.toISOString() ?? null}::timestamptz end`,
            })
            .where(and(identity(scope), eq(links.schemaLeaseToken, token), gt(links.schemaLeaseExpiresAt, now)))
            .returning({ id: links.knowledgeModelId });
        return !!row;
    }

    async apply(scope: Scope, input: { sourceId: string; expectedRevision: number; checkedAt: Date; contentText: string; evidence: SchemaEvidence; userId: string }) {
        return this.db.transaction(async tx => {
            await lockDirectory(tx, scope);
            const [link] = await tx
                .select()
                .from(links)
                .where(and(identity(scope), eq(links.schemaCheckedAt, input.checkedAt), isNull(links.schemaFailure), isNull(links.schemaLeaseToken)))
                .for('update');
            if (!link) throw new DatabaseError('Structure changed. Review the latest preview.', 409);
            const source = await localDocument(tx, scope.knowledgeModelId, input.sourceId);
            if (source.connectionId !== scope.connectionId || source.systemRole) throw new DatabaseError('Document unavailable.', 409);
            await assertSourceLink(tx, scope, scope.connectionId);
            const version = await amendSourceVersion(
                tx,
                { ...scope, sourceId: source.id },
                { contentText: input.contentText, expectedRevision: input.expectedRevision },
                { createdBy: input.userId, origin: 'manual' },
            );
            await tx
                .update(docs)
                .set({ schemaEvidence: { ...input.evidence, connectionId: scope.connectionId } })
                .where(eq(docs.id, source.id));
            await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, scope.knowledgeModelId));
            return version.revision;
        });
    }
}
