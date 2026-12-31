import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import { objectKey, objectKind, objectParents, type KnowledgeTarget, type ObjectDocument } from '@dory/shared/types/knowledge-object';
import { isPluginConnection } from '@getdory/app-protocol';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import {
    connections,
    knowledgeAppSources,
    knowledgeModels as models,
    knowledgeModelSources as links,
    knowledgeObjectBindings as bindings,
    knowledgeSources as sources,
    knowledgeConnectorItems as items,
} from '../../schemas';
import type { QueryDatabase } from '../sql-console/save-queries';
import { assertDestination, lockDirectory } from './directory';
import { amendSourceVersion } from './source-versions';

export type Owner = { organizationId: string; userId: string };
export type Scope = Owner & { knowledgeModelId: string | null; includeTeam?: boolean; allowTeamWrite?: boolean };
export type Selection = Scope & { target: KnowledgeTarget };
export type Address = Omit<KnowledgeTarget, 'connectionId'>;
type Binding = Owner & { knowledgeModelId: string };
export type InitialObject = { userId: string; target: KnowledgeTarget };
type Entry = Binding & { target: KnowledgeTarget; connectionId?: string };
type DocumentChange = Entry & { sourceId: string; expectedRevision: number };
type Tx = Pick<QueryDatabase, 'select' | 'insert' | 'update' | 'delete'>;

export function conflict(): never {
    throw new DatabaseError('Object knowledge changed. Review the latest version.', 409);
}
export function invalid(): never {
    throw new DatabaseError('Invalid object knowledge input.', 400);
}
export function valid(value: string) {
    return !!value?.trim() && !value.includes('\0');
}

// Preserve the original JSONB keys of database and table addresses. Only new
// kinds require a discriminator. Never infer path segments from a dotted name.
export function address(target: KnowledgeTarget): Address {
    const { connectionId, catalog, database, schema, table } = target;
    const kind = objectKind(target);
    if (!valid(connectionId) || (catalog != null && !valid(catalog)) || (table !== null && !valid(table)) || (schema !== null && !valid(schema))) invalid();
    if (kind === 'connection') {
        if (database !== '' || schema !== null || table !== null || catalog != null) invalid();
    } else {
        if (!valid(database) && !(database === '' && isPluginConnection(connectionId) && table !== null && schema === null)) invalid();
        if (kind === 'database' && (schema !== null || table !== null)) invalid();
        if (kind === 'schema' && (schema === null || table !== null)) invalid();
        if ((kind === 'table' || kind === 'view') && table === null) invalid();
        if (!['database', 'schema', 'table', 'view'].includes(kind)) invalid();
    }
    return { database, schema, table, ...(catalog && { catalog }), ...(kind !== 'database' && kind !== 'table' && { objectType: kind }) };
}

export function activeSource(organizationId: string, connectionId: string) {
    const source = isPluginConnection(connectionId) ? knowledgeAppSources : connections;
    const live = and(eq(source.id, connectionId), eq(source.organizationId, organizationId), source === connections ? isNull(connections.deletedAt) : undefined);
    return { source, live };
}

// The caller checks grants. Lock both the live source and selected binding so
// an unlink cannot widen the scope of a concurrent operation.
export async function active(tx: Pick<Tx, 'select'>, scope: Scope, connectionId: string) {
    const { organizationId, userId, knowledgeModelId } = scope;
    if (!valid(organizationId) || !valid(userId) || !valid(connectionId) || (knowledgeModelId !== null && !valid(knowledgeModelId))) return false;
    const { source, live } = activeSource(organizationId, connectionId);
    const query = tx.select({ id: source.id }).from(source);
    if (knowledgeModelId === null) return !!(await query.where(live).for('share')).length;
    const [binding] = await query
        .innerJoin(links, eq(links.connectionId, source.id))
        .innerJoin(models, eq(models.id, links.knowledgeModelId))
        .where(and(live, eq(models.organizationId, organizationId), eq(models.id, knowledgeModelId)))
        .for('share');
    return !!binding;
}

export function documentFilter(organizationId: string, knowledgeModelId: string, connectionId: string) {
    return and(eq(sources.organizationId, organizationId), eq(sources.knowledgeModelId, knowledgeModelId), eq(sources.connectionId, connectionId), isNotNull(sources.objectTarget));
}

export function bindingScope(scope: Binding, connectionId: string) {
    return and(eq(bindings.organizationId, scope.organizationId), eq(bindings.knowledgeModelId, scope.knowledgeModelId), eq(bindings.connectionId, connectionId));
}

function sharedEntry(input: Entry) {
    return and(bindingScope(input, input.target.connectionId), eq(bindings.objectTarget, address(input.target)), isNull(bindings.userId), isNull(bindings.removedAt));
}

export async function lockSource(tx: Tx, input: Binding, connectionId: string) {
    await lockDirectory(tx, input);
    if (!(await active(tx, input, connectionId))) throw new DatabaseError('Knowledge source unavailable.', 404);
}

// The enclosing transaction has inserted or locked the model. Check the
// just-created source link before adding the first shared path.
export async function addInitialObject(tx: Tx, model: Omit<Binding, 'userId'>, connectionId: string, initial: InitialObject) {
    const scope = { organizationId: model.organizationId, knowledgeModelId: model.knowledgeModelId, userId: initial.userId };
    if (!(await active(tx, scope, connectionId))) throw new DatabaseError('Knowledge source unavailable.', 404);
    await enroll(tx, scope, connectionId, [initial.target], 'explicit');
}

// Explicit additions can restore a removed path. A background save or retry
// must never undo a deliberate removal or silently reattach a document.
export async function enroll(tx: Tx, scope: Binding, connectionId: string, targets: KnowledgeTarget[], mode: 'explicit' | 'personal' | 'team') {
    const path = new Map<string, Address>();
    for (const target of targets) {
        if (target.connectionId !== connectionId) invalid();
        for (const part of [...objectParents(target), target]) path.set(objectKey(part), address(part));
    }
    if (!path.size) invalid();
    const userId = mode === 'personal' ? scope.userId : null;
    const removed = and(
        bindingScope(scope, connectionId),
        userId === null ? isNull(bindings.userId) : eq(bindings.userId, userId),
        inArray(bindings.objectTarget, [...path.values()]),
        isNotNull(bindings.removedAt),
    );
    if (mode === 'explicit') {
        await tx.update(bindings).set({ removedAt: null }).where(removed);
    } else if ((await tx.select({ id: bindings.id }).from(bindings).where(removed).limit(1)).length) {
        return;
    }
    const { organizationId, knowledgeModelId } = scope;
    await tx
        .insert(bindings)
        .values([...path.values()].map(objectTarget => ({ organizationId, knowledgeModelId, connectionId, userId, objectTarget })))
        .onConflictDoNothing();
}

async function previous(tx: Pick<Tx, 'select'>, input: Entry): Promise<ObjectDocument | undefined> {
    const [doc] = await tx
        .select({ sourceId: sources.id, revision: sources.currentRevision, contentText: sources.contentText })
        .from(bindings)
        .innerJoin(sources, eq(sources.id, bindings.previousSourceId))
        .leftJoin(items, eq(items.knowledgeSourceId, sources.id))
        .where(
            and(
                sharedEntry(input),
                eq(sources.organizationId, input.organizationId),
                eq(sources.knowledgeModelId, input.knowledgeModelId),
                eq(sources.connectionId, input.target.connectionId),
                eq(sources.format, 'markdown'),
                isNull(sources.systemRole),
                isNull(sources.objectTarget),
                isNull(items.connectorId),
            ),
        );
    if (!doc?.revision) return;
    return { ...doc, revision: doc.revision, knowledgeModelId: input.knowledgeModelId, target: input.target };
}

export class ObjectBindings {
    constructor(protected readonly db: QueryDatabase) {}

    async findBindings(
        input: Owner & { knowledgeModelIds: string[]; target?: KnowledgeTarget; query?: string; limit?: number },
    ): Promise<{ knowledgeModelId: string; target: KnowledgeTarget }[]> {
        const { organizationId, userId, knowledgeModelIds, target } = input;
        if (!valid(organizationId) || !valid(userId) || !knowledgeModelIds.length) return [];
        const q = input.query?.trim();
        const path = sql`concat_ws('.', coalesce(${connections.name}, ${knowledgeAppSources.name}), ${bindings.objectTarget}->>'catalog', ${bindings.objectTarget}->>'database', ${bindings.objectTarget}->>'schema', ${bindings.objectTarget}->>'table')`;
        const lookup = this.db
            .select({ knowledgeModelId: bindings.knowledgeModelId, connectionId: bindings.connectionId, objectTarget: bindings.objectTarget })
            .from(bindings)
            .innerJoin(models, and(eq(models.id, bindings.knowledgeModelId), eq(models.organizationId, organizationId)))
            .innerJoin(links, and(eq(links.knowledgeModelId, bindings.knowledgeModelId), eq(links.connectionId, bindings.connectionId)))
            .leftJoin(connections, eq(connections.id, links.nativeConnectionId))
            .leftJoin(knowledgeAppSources, eq(knowledgeAppSources.id, links.appConnectionId))
            .where(
                and(
                    eq(bindings.organizationId, organizationId),
                    inArray(bindings.knowledgeModelId, knowledgeModelIds),
                    or(isNull(bindings.userId), eq(bindings.userId, userId)),
                    isNull(bindings.removedAt),
                    or(and(eq(connections.organizationId, organizationId), isNull(connections.deletedAt)), eq(knowledgeAppSources.organizationId, organizationId)),
                    target ? and(eq(bindings.connectionId, target.connectionId), eq(bindings.objectTarget, address(target))) : undefined,
                    q ? sql`strpos(lower(${path}),lower(${q})) > 0` : undefined,
                ),
            )
            .groupBy(bindings.knowledgeModelId, bindings.connectionId, bindings.objectTarget)
            .orderBy(asc(bindings.knowledgeModelId), asc(bindings.connectionId), asc(bindings.objectTarget));
        const rows = await (input.limit === undefined && target ? lookup : lookup.limit(Math.max(1, Math.min(input.limit ?? 100, 500))));
        return rows.map(({ knowledgeModelId, connectionId, objectTarget }) => ({ knowledgeModelId, target: { connectionId, ...objectTarget } }));
    }

    async addObjects(input: Binding & { connectionId: string; targets: KnowledgeTarget[] }) {
        await this.db.transaction(async tx => {
            await lockSource(tx, input, input.connectionId);
            await enroll(tx, input, input.connectionId, input.targets, 'explicit');
        });
    }

    protected async previousDocument(input: Entry) {
        return this.db.transaction(async tx => {
            if (await active(tx, input, input.target.connectionId)) return previous(tx, input);
        });
    }

    async removeObject(input: Entry & { personal?: boolean }) {
        const { target, organizationId, knowledgeModelId, userId, personal } = input;
        const { connectionId } = target;
        if (input.connectionId && input.connectionId !== connectionId) invalid();
        address(target);
        await this.db.transaction(async tx => {
            await lockSource(tx, input, connectionId);
            const selected = await tx
                .select({ id: bindings.id, objectTarget: bindings.objectTarget })
                .from(bindings)
                .where(and(bindingScope(input, connectionId), personal ? eq(bindings.userId, userId) : isNull(bindings.userId), isNull(bindings.removedAt)));
            const root = objectKey(target);
            const removed = selected.filter(({ objectTarget }) => {
                const child = { connectionId, ...objectTarget };
                return objectKey(child) === root || objectParents(child).some(parent => objectKey(parent) === root);
            });
            if (!removed.length) return;
            if (!personal) {
                const byTarget = new Map(removed.map(row => [objectKey({ connectionId, ...row.objectTarget }), row.id]));
                const docs = await tx
                    .select({ sourceId: sources.id, objectTarget: sources.objectTarget, revision: sources.currentRevision })
                    .from(sources)
                    .where(
                        and(
                            documentFilter(organizationId, knowledgeModelId, connectionId),
                            inArray(
                                sources.objectTarget,
                                removed.map(row => row.objectTarget),
                            ),
                        ),
                    );
                for (const doc of docs) {
                    if (!doc.objectTarget || !doc.revision) conflict();
                    const id = byTarget.get(objectKey({ connectionId, ...doc.objectTarget }));
                    if (!id) conflict();
                    const name = [doc.objectTarget.catalog, doc.objectTarget.database, doc.objectTarget.schema, doc.objectTarget.table].filter(Boolean).join('.') || 'Connection';
                    const fileName = name.replace(/[\\/]/gu, '-').slice(0, 120) + '-' + newEntityId() + '.md';
                    await assertDestination(tx, knowledgeModelId, null, fileName, doc.sourceId);
                    await amendSourceVersion(
                        tx,
                        { organizationId, knowledgeModelId, sourceId: doc.sourceId },
                        { fileName, expectedRevision: doc.revision },
                        { createdBy: userId, origin: 'renamed' },
                        null,
                    );
                    await tx.update(bindings).set({ previousSourceId: doc.sourceId }).where(eq(bindings.id, id));
                }
            }
            await tx
                .update(bindings)
                .set({ removedAt: new Date() })
                .where(
                    inArray(
                        bindings.id,
                        removed.map(row => row.id),
                    ),
                );
            if (!personal) await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, knowledgeModelId));
        });
    }

    async relinkDocument(input: DocumentChange) {
        const { target, organizationId, knowledgeModelId, sourceId, expectedRevision } = input;
        if (input.connectionId && input.connectionId !== target.connectionId) invalid();
        await this.db.transaction(async tx => {
            await lockSource(tx, input, target.connectionId);
            const candidate = await previous(tx, input);
            if (!candidate || candidate.sourceId !== sourceId || candidate.revision !== expectedRevision) conflict();
            const [existing] = await tx
                .select({ id: sources.id })
                .from(sources)
                .where(and(documentFilter(organizationId, knowledgeModelId, target.connectionId), eq(sources.objectTarget, address(target))));
            if (existing) conflict();
            await amendSourceVersion(
                tx,
                { organizationId, knowledgeModelId, sourceId },
                { fileName: 'object-' + newEntityId() + '.md', folderId: null, expectedRevision },
                { createdBy: input.userId, origin: 'renamed' },
                address(target),
            );
            await tx.update(bindings).set({ previousSourceId: null }).where(sharedEntry(input));
            await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, knowledgeModelId));
        });
    }

    async deleteDocument(input: DocumentChange) {
        const { target, organizationId, knowledgeModelId, sourceId, expectedRevision } = input;
        if (input.connectionId && input.connectionId !== target.connectionId) invalid();
        await this.db.transaction(async tx => {
            await lockSource(tx, input, target.connectionId);
            const [removed] = await tx
                .delete(sources)
                .where(
                    and(
                        documentFilter(organizationId, knowledgeModelId, target.connectionId),
                        eq(sources.objectTarget, address(target)),
                        eq(sources.id, sourceId),
                        eq(sources.currentRevision, expectedRevision),
                    ),
                )
                .returning({ id: sources.id });
            if (!removed) conflict();
            await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, knowledgeModelId));
        });
    }
}
