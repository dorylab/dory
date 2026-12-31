import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import {
    objectKey,
    objectKind,
    type KnowledgeObjectIndex,
    type KnowledgeTarget,
    type ObjectDocument,
    type ObjectKnowledge,
    type ObjectMemory,
} from '@dory/shared/types/knowledge-object';
import { and, count, desc, eq, exists, inArray, isNotNull, isNull, max, or, sql } from 'drizzle-orm';

import {
    knowledgeMemories as legacy,
    knowledgeMemoryVersions as versions,
    knowledgeModels as models,
    knowledgeModelSources as links,
    knowledgeObjectBindings as bindings,
    knowledgeObjectMemories as memories,
    knowledgeObjectMemoryRequests as requests,
    knowledgeSources as sources,
} from '../../schemas';
import {
    active,
    activeSource,
    address,
    bindingScope,
    conflict,
    documentFilter,
    enroll,
    invalid,
    lockSource,
    ObjectBindings,
    valid,
    type Address,
    type Owner,
    type Scope,
    type Selection,
} from './object-bindings';
import { lockDirectory } from './directory';
import type { QueryDatabase } from '../sql-console/save-queries';
import { amendSourceVersion, createSourceVersion } from './source-versions';
import { validateKnowledgeSource } from './validation';

type Context = Owner & { targets: KnowledgeTarget[]; knowledgeModelIds: string[]; includePersonal: boolean; includeTeam?: boolean; allowTeamWrite?: boolean };
type DocumentEdit = Selection & { knowledgeModelId: string; contentText: string; expectedRevision: number | null };
type MemoryOwner = Selection & { visibility?: ObjectMemory['visibility'] };
type MemoryEdit = MemoryOwner & {
    id?: string;
    previousKnowledgeModelId?: string | null;
    expectedRevision: number | null;
    requestId: string;
    text: string;
    origin: ObjectMemory['origin'];
};

function hash(...parts: unknown[]) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function owned(scope: MemoryOwner, connectionId: string) {
    const visibility = scope.visibility ?? 'personal';
    if (visibility === 'team' && !scope.allowTeamWrite) throw new DatabaseError('Team memory write access required.', 403);
    return and(
        eq(memories.organizationId, scope.organizationId),
        eq(memories.visibility, visibility),
        visibility === 'personal' ? eq(memories.userId, scope.userId) : undefined,
        eq(memories.connectionId, connectionId),
    );
}

function exact(model: string | null) {
    return model === null ? isNull(memories.knowledgeModelId) : eq(memories.knowledgeModelId, model);
}

function audience(userId: string, personal: boolean, team: boolean) {
    return or(personal ? and(eq(memories.visibility, 'personal'), eq(memories.userId, userId)) : undefined, team ? eq(memories.visibility, 'team') : undefined) ?? sql`false`;
}

const memoryFields = {
    id: memories.id,
    knowledgeModelId: memories.knowledgeModelId,
    text: memories.text,
    origin: memories.origin,
    revision: memories.revision,
    visibility: memories.visibility,
    updatedAt: memories.updatedAt,
};

function memoryResult(row: Pick<typeof memories.$inferSelect, keyof typeof memoryFields>, target: KnowledgeTarget, allowTeamWrite?: boolean): ObjectMemory {
    const { id, knowledgeModelId, text, origin, revision, visibility, updatedAt } = row;
    return { id, knowledgeModelId, text, origin, revision, visibility, updatedAt: updatedAt.toISOString(), canEdit: visibility === 'personal' || !!allowTeamWrite, target };
}

// Both manual edits and candidate confirmations hold the model and source
// locks in their enclosing transaction.
export async function writeLockedObjectDocument(
    tx: Pick<QueryDatabase, 'select' | 'insert' | 'update' | 'delete'>,
    input: DocumentEdit,
    review?: { sourceId: string | null; sharedEntry: boolean },
): Promise<ObjectDocument> {
    const { organizationId, knowledgeModelId, userId: createdBy, target, expectedRevision, contentText } = input;
    const { connectionId } = target;
    const objectTarget = address(target);
    if (!valid(contentText) || contentText.length > 120000 || !valid(knowledgeModelId)) invalid();
    const [existing] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(documentFilter(organizationId, knowledgeModelId, connectionId), eq(sources.objectTarget, objectTarget)));
    if (existing && expectedRevision === null) conflict();
    if (!existing && expectedRevision !== null) conflict();
    if (review && (existing?.id ?? null) !== review.sourceId) conflict();
    if (!existing || review) {
        // An initial save may promote one's own personal entry. Reject
        // a stale editor whose only visible path was removed meanwhile.
        const paths = await tx
            .select({ removedAt: bindings.removedAt, userId: bindings.userId })
            .from(bindings)
            .where(and(bindingScope(input, connectionId), eq(bindings.objectTarget, objectTarget), or(isNull(bindings.userId), eq(bindings.userId, createdBy))));
        const live = paths.filter(path => !path.removedAt);
        if (!live.length && (review || paths.length)) conflict();
        // If sharing changed since preview, ask again before promoting a private path.
        const promotesPrivatePath = !live.some(path => path.userId === null);
        if (review && review.sharedEntry !== promotesPrivatePath) conflict();
        if (!existing) await enroll(tx, input, connectionId, [target], 'explicit');
    }
    // The dictionary renders the structured address. An opaque storage
    // name cannot collide with a namesake table under another schema.
    const version =
        expectedRevision !== null
            ? await amendSourceVersion(tx, { organizationId, knowledgeModelId, sourceId: existing.id }, { contentText, expectedRevision }, { origin: 'manual', createdBy })
            : await createSourceVersion(
                  tx,
                  {
                      organizationId,
                      knowledgeModelId,
                      connectionId,
                      objectTarget,
                      createdBy,
                      ...validateKnowledgeSource('object-' + newEntityId() + '.md', contentText),
                  },
                  { origin: 'created', createdBy },
              );
    await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, knowledgeModelId));
    return { sourceId: version.sourceId, knowledgeModelId, target, contentText, revision: version.revision };
}

export class KnowledgeObjectStore extends ObjectBindings {
    async read(input: Selection): Promise<ObjectKnowledge> {
        const { documents, memories } = await this.resolve(
            {
                ...input,
                targets: [input.target],
                knowledgeModelIds: input.knowledgeModelId === null ? [] : [input.knowledgeModelId],
                includePersonal: true,
            },
            false,
        );
        const document = documents[0] ?? null;
        const previousDocument =
            input.knowledgeModelId && input.allowTeamWrite && !document ? await this.previousDocument({ ...input, knowledgeModelId: input.knowledgeModelId }) : undefined;
        return { document, memories, ...(previousDocument && { previousDocument }) };
    }

    async readContext(input: Context) {
        return this.resolve(input, true);
    }

    // Agent calls must select one base. Multiple candidates never mean consent
    // to combine definitions. Direct reads may still manage detached notes.
    private async resolve({ organizationId, userId, knowledgeModelIds, targets, includePersonal, includeTeam, allowTeamWrite }: Context, forAgent: boolean) {
        const result: { documents: ObjectDocument[]; memories: ObjectMemory[] } = { documents: [], memories: [] };
        if (!targets.length || !valid(organizationId) || !valid(userId) || !knowledgeModelIds.every(valid)) return result;
        const selected = new Set(knowledgeModelIds);
        const modelId = selected.size === 1 ? knowledgeModelIds[0] : null;
        const withTeam = includeTeam ?? modelId !== null;
        const grouped = new Map<string, Address[]>();
        for (const target of targets) {
            const items = grouped.get(target.connectionId) ?? [];
            items.push(address(target));
            grouped.set(target.connectionId, items);
        }
        const matches = (table: typeof sources | typeof memories) => {
            const liveTarget = or(
                ...Array.from(grouped, ([connectionId, items]) => {
                    const { source, live } = activeSource(organizationId, connectionId);
                    return and(eq(table.connectionId, connectionId), inArray(table.objectTarget, items), exists(this.db.select({ id: source.id }).from(source).where(live)));
                }),
            );
            const base = and(eq(table.organizationId, organizationId), liveTarget);
            if (!modelId) return and(base, isNull(table.knowledgeModelId));
            const linked = this.db
                .select({ id: links.knowledgeModelId })
                .from(links)
                .innerJoin(models, eq(models.id, links.knowledgeModelId))
                .where(and(eq(models.organizationId, organizationId), eq(models.id, modelId), eq(links.connectionId, table.connectionId)));
            const bindingOwner =
                table === sources
                    ? isNull(bindings.userId)
                    : or(and(eq(memories.visibility, 'team'), isNull(bindings.userId)), and(eq(memories.visibility, 'personal'), eq(bindings.userId, userId)));
            const bound = this.db
                .select({ id: bindings.id })
                .from(bindings)
                .where(
                    and(
                        eq(bindings.organizationId, organizationId),
                        eq(bindings.knowledgeModelId, modelId),
                        eq(bindings.connectionId, table.connectionId),
                        eq(bindings.objectTarget, table.objectTarget),
                        isNull(bindings.removedAt),
                        bindingOwner,
                    ),
                );
            const scoped = and(eq(table.knowledgeModelId, modelId), forAgent ? exists(bound) : undefined);
            return and(base, exists(linked), or(isNull(table.knowledgeModelId), scoped));
        };
        const docs = this.db
            .select({
                id: sources.id,
                knowledgeModelId: sql<string | null>`${sources.knowledgeModelId}`,
                text: sources.contentText,
                origin: sql<ObjectMemory['origin'] | null>`null::text`,
                revision: sources.currentRevision,
                visibility: sql<ObjectMemory['visibility'] | null>`null::text`,
                updatedAt: sources.updatedAt,
                connectionId: sources.connectionId,
                objectTarget: sources.objectTarget,
            })
            .from(sources)
            .where(and(isNotNull(sources.objectTarget), matches(sources)));
        const rows = await docs
            .unionAll(
                this.db
                    .select({ ...memoryFields, connectionId: memories.connectionId, objectTarget: memories.objectTarget })
                    .from(memories)
                    .where(and(audience(userId, includePersonal, withTeam), matches(memories))),
            )
            .orderBy(desc(sources.updatedAt), sources.id);
        for (const { id, knowledgeModelId, text, origin, revision, connectionId, objectTarget, visibility, updatedAt } of rows) {
            if (!connectionId || !objectTarget || !revision) continue;
            const target = { connectionId, ...objectTarget };
            if (origin && visibility) result.memories.push(memoryResult({ id, knowledgeModelId, text, origin, revision, visibility, updatedAt }, target, allowTeamWrite));
            else if (knowledgeModelId) result.documents.push({ sourceId: id, knowledgeModelId, contentText: text, revision, target });
        }
        return result;
    }

    async list(input: Scope & { connectionId: string }): Promise<KnowledgeObjectIndex[]> {
        const { connectionId, knowledgeModelId, organizationId, userId } = input;
        if (knowledgeModelId === null) return [];
        return this.db.transaction(async tx => {
            if (!(await active(tx, input, connectionId))) return [];
            const objects = new Map<string, KnowledgeObjectIndex>();
            const entries = await tx
                .select({ target: bindings.objectTarget, userId: bindings.userId })
                .from(bindings)
                .where(and(bindingScope({ ...input, knowledgeModelId }, connectionId), isNull(bindings.removedAt), or(isNull(bindings.userId), eq(bindings.userId, userId))));
            for (const entry of entries) {
                const target = { connectionId, ...entry.target };
                const key = objectKey(target);
                const value = objects.get(key) ?? { target, hasDocument: false, memoryCount: 0, shared: false, personal: false, updatedAt: null };
                if (entry.userId === null) value.shared = true;
                else value.personal = true;
                objects.set(key, value);
            }
            if (!objects.size) return [];
            function record(entry: KnowledgeObjectIndex | undefined, updated: Date | null, count?: number) {
                if (!entry) return;
                if (count !== undefined) entry.memoryCount += count;
                else entry.hasDocument = true;
                if (updated && (!entry.updatedAt || entry.updatedAt < updated.toISOString())) entry.updatedAt = updated.toISOString();
            }
            const docs = await tx
                .select({ target: sources.objectTarget, updatedAt: sources.updatedAt })
                .from(sources)
                .where(documentFilter(organizationId, knowledgeModelId, connectionId));
            for (const doc of docs) if (doc.target) record(objects.get(objectKey({ connectionId, ...doc.target })), doc.updatedAt);
            const groups = await tx
                .select({ target: memories.objectTarget, total: count(), updatedAt: max(memories.updatedAt) })
                .from(memories)
                .where(
                    and(
                        eq(memories.organizationId, organizationId),
                        eq(memories.connectionId, connectionId),
                        audience(userId, true, input.includeTeam !== false),
                        or(exact(null), exact(knowledgeModelId)),
                    ),
                )
                .groupBy(memories.objectTarget);
            for (const group of groups) record(objects.get(objectKey({ connectionId, ...group.target })), group.updatedAt, group.total);
            const root = [...objects.values()].find(row => objectKind(row.target) === 'connection');
            if (root) {
                const [history] = await tx
                    .select({ total: count(), updatedAt: max(versions.createdAt) })
                    .from(legacy)
                    .innerJoin(versions, and(eq(versions.memoryId, legacy.id), eq(versions.revision, legacy.revision)))
                    .where(
                        and(
                            eq(legacy.organizationId, organizationId),
                            eq(legacy.connectionId, connectionId),
                            sql`length(trim(${versions.contentText})) > 0`,
                            or(eq(legacy.userId, userId), input.includeTeam !== false ? eq(legacy.knowledgeModelId, knowledgeModelId) : undefined),
                        ),
                    );
                record(root, history.updatedAt, history.total);
            }
            return [...objects.values()].sort(
                ({ target: a }, { target: b }) =>
                    (a.catalog ?? '').localeCompare(b.catalog ?? '') ||
                    a.database.localeCompare(b.database) ||
                    (a.schema ?? '').localeCompare(b.schema ?? '') ||
                    (a.table ?? '').localeCompare(b.table ?? '') ||
                    objectKind(a).localeCompare(objectKind(b)),
            );
        });
    }

    async saveDocument(input: DocumentEdit): Promise<ObjectDocument> {
        return this.db.transaction(async tx => {
            await lockSource(tx, input, input.target.connectionId);
            return writeLockedObjectDocument(tx, input);
        });
    }

    async saveMemory(input: MemoryEdit): Promise<ObjectMemory> {
        const { organizationId, userId, target, knowledgeModelId, previousKnowledgeModelId, origin, requestId, expectedRevision, id } = input;
        const { connectionId } = target;
        const objectTarget = address(target);
        const text = input.text.trim();
        if (!valid(requestId) || !valid(text) || input.text.length > 2000) invalid();
        if (id === undefined && (expectedRevision !== null || previousKnowledgeModelId !== undefined)) invalid();
        if (id !== undefined && (!valid(id) || previousKnowledgeModelId === undefined || !expectedRevision)) invalid();
        const key = hash(organizationId, userId, requestId);
        const visibility = input.visibility ?? 'personal';
        const fingerprint = hash(
            connectionId,
            objectTarget,
            knowledgeModelId,
            previousKnowledgeModelId,
            id,
            expectedRevision,
            origin,
            text,
            ...(visibility === 'team' ? ['team'] : []),
        );
        const ruleHash = hash(text.replace(/\s+/gu, ' '));
        return this.db.transaction(async tx => {
            const scopes = [knowledgeModelId, previousKnowledgeModelId].filter((v): v is string => !!v);
            for (const modelId of [...new Set(scopes)].sort()) await lockDirectory(tx, { organizationId, knowledgeModelId: modelId });
            if (!(await active(tx, input, connectionId))) throw new DatabaseError('Memory source unavailable.', 404);
            const revision = (expectedRevision ?? 0) + 1;
            const [first] = await tx.insert(requests).values({ key, fingerprint, revision }).onConflictDoNothing().returning({ key: requests.key });
            const owner = and(owned(input, connectionId), eq(memories.objectTarget, objectTarget));
            if (!first) {
                const [prior] = await tx
                    .select(memoryFields)
                    .from(memories)
                    .innerJoin(requests, and(eq(memories.id, requests.memoryId), eq(memories.revision, requests.revision)))
                    .where(and(owner, exact(knowledgeModelId), eq(requests.key, key), eq(requests.fingerprint, fingerprint)));
                if (!prior) conflict();
                return memoryResult(prior, target, input.allowTeamWrite);
            }
            let result: Pick<typeof memories.$inferSelect, keyof typeof memoryFields>;
            const matching = and(owner, exact(knowledgeModelId), eq(memories.ruleHash, ruleHash));
            if (id !== undefined && expectedRevision !== null && previousKnowledgeModelId !== undefined) {
                if (previousKnowledgeModelId !== knowledgeModelId && !(await active(tx, { ...input, knowledgeModelId: previousKnowledgeModelId }, connectionId))) {
                    throw new DatabaseError('Previous memory source unavailable.', 404);
                }
                const [prior] = await tx
                    .select(memoryFields)
                    .from(memories)
                    .where(and(owner, exact(previousKnowledgeModelId), eq(memories.id, id)))
                    .for('update');
                if (!prior) throw new DatabaseError('Memory unavailable.', 404);
                if (prior.revision !== expectedRevision) conflict();
                // Two different rules may be edited into the same value at
                // once. Let the unique constraint arbitrate the collision.
                try {
                    [result] = await tx.update(memories).set({ knowledgeModelId, text, ruleHash, revision }).where(eq(memories.id, id)).returning(memoryFields);
                } catch (error) {
                    const cause = error instanceof Error ? error.cause : null;
                    if (
                        cause instanceof Error &&
                        'code' in cause &&
                        cause.code === '23505' &&
                        'constraint' in cause &&
                        (cause.constraint === 'knowledge_object_memory_rule' || cause.constraint === 'knowledge_object_team_rule')
                    )
                        conflict();
                    throw error;
                }
            } else {
                const [created] = await tx
                    .insert(memories)
                    .values({ organizationId, userId, connectionId, knowledgeModelId, objectTarget, visibility, origin, text, ruleHash, revision })
                    .onConflictDoNothing()
                    .returning(memoryFields);
                result = created ?? (await tx.select(memoryFields).from(memories).where(matching).for('share'))[0];
                if (!result) conflict();
            }
            if (knowledgeModelId && (!id || previousKnowledgeModelId !== knowledgeModelId)) {
                await enroll(tx, { organizationId, knowledgeModelId, userId }, connectionId, [target], visibility);
            }
            await tx.update(requests).set({ memoryId: result.id, revision: result.revision }).where(eq(requests.key, key));
            return memoryResult(result, target, input.allowTeamWrite);
        });
    }

    async deleteMemory(input: MemoryOwner & { id: string; expectedRevision: number }): Promise<boolean> {
        const { target, knowledgeModelId, id, expectedRevision } = input;
        const { connectionId } = target;
        const objectTarget = address(target);
        return this.db.transaction(async tx => {
            if (!(await active(tx, input, connectionId))) return false;
            const [deleted] = await tx
                .delete(memories)
                .where(
                    and(owned(input, connectionId), exact(knowledgeModelId), eq(memories.objectTarget, objectTarget), eq(memories.id, id), eq(memories.revision, expectedRevision)),
                )
                .returning({ id: memories.id });
            return !!deleted;
        });
    }
}
