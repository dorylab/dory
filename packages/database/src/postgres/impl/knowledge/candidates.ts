import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { Candidate, CandidateCapture, CandidateChoice, CandidateDecision, CandidateUpdate } from '@dory/shared/types/knowledge-candidate';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { and, asc, desc, eq, exists, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
    connections,
    knowledgeAppSources,
    knowledgeCandidateDecisions as decisions,
    knowledgeCandidates as candidates,
    knowledgeCandidateSources as sources,
    knowledgeModels as models,
    knowledgeModelSources as links,
    knowledgeObjectBindings as bindings,
} from '../../schemas';
import type { QueryDatabase } from '../sql-console/save-queries';
import { active, address, conflict, enroll, invalid, valid, type Owner } from './object-bindings';

type Tx = Pick<QueryDatabase, 'select' | 'insert' | 'update' | 'delete'>;
type Row = typeof candidates.$inferSelect;
type ById = Owner & { id: string };
type Revision = ById & { expectedRevision: number };
type Analysis = Owner & Pick<CandidateDecision, 'workId' | 'analysisId' | 'knowledgeModelId'>;
type List = Owner & { connectionId?: string; target?: KnowledgeTarget; sourceKeys?: string[]; knowledgeModelId?: string | null; preferences?: boolean };
type Receipt = Pick<NonNullable<Row['receipt']>, 'knowledgeModelId' | 'revision' | 'sourceId'>;

function owned(input: Owner) {
    return and(eq(candidates.organizationId, input.organizationId), eq(candidates.userId, input.userId));
}

// The caller checks the member's current grants. Re-check live references in storage
// too, including when the client still holds a message or an old decision ID.
function visible(tx: Tx, input: Owner) {
    const native = tx
        .select({ id: connections.id })
        .from(connections)
        .where(and(eq(connections.id, candidates.nativeConnectionId), eq(connections.organizationId, input.organizationId), isNull(connections.deletedAt)));
    const app = tx
        .select({ id: knowledgeAppSources.id })
        .from(knowledgeAppSources)
        .where(and(eq(knowledgeAppSources.id, candidates.appConnectionId), eq(knowledgeAppSources.organizationId, input.organizationId)));
    const linked = tx
        .select({ id: models.id })
        .from(models)
        .innerJoin(links, eq(links.knowledgeModelId, models.id))
        .where(and(eq(models.organizationId, input.organizationId), eq(models.id, candidates.knowledgeModelId), eq(links.connectionId, candidates.connectionId)));
    return and(owned(input), or(eq(candidates.scope, 'personal'), exists(native), exists(app)), or(isNull(candidates.knowledgeModelId), exists(linked)));
}

function sourceFilter(tx: Tx, keys: string[]) {
    return exists(
        tx
            .select({ id: sources.candidateId })
            .from(sources)
            .where(and(eq(sources.candidateId, candidates.id), inArray(sources.sourceKey, keys))),
    );
}

function output(row: Row, sourceKeys: string[]): Candidate {
    const { id, connectionId, objectTarget, text, kind, scope, revision, sourceModelId, knowledgeModelId, origin, impact, status, muted, preferenceKey } = row;
    return {
        id,
        text,
        kind,
        scope,
        revision,
        connectionId,
        sourceModelId,
        knowledgeModelId,
        origin,
        impact,
        status,
        muted,
        preferenceKey,
        sourceKeys,
        createdAt: row.createdAt.toISOString(),
        target: connectionId && objectTarget ? { connectionId, ...objectTarget } : null,
    };
}

async function withSources(tx: Tx, rows: Row[]): Promise<Candidate[]> {
    if (!rows.length) return [];
    const keys = new Map<string, string[]>();
    for (const key of await tx
        .select()
        .from(sources)
        .where(
            inArray(
                sources.candidateId,
                rows.map(r => r.id),
            ),
        )
        .orderBy(sources.sourceKey)) {
        const list = keys.get(key.candidateId) ?? [];
        list.push(key.sourceKey);
        keys.set(key.candidateId, list);
    }
    return rows.map(row => output(row, keys.get(row.id) ?? []));
}

function unavailable(): never {
    throw new DatabaseError('Candidate unavailable.', 404);
}
function clean(text?: string) {
    if (!text || !valid(text) || text.length > 2000) invalid();
    return text.trim();
}

function fingerprint(kind: Candidate['kind'], preferenceKey: string | null, text: string) {
    return createHash('sha256')
        .update(JSON.stringify([kind, preferenceKey, text.replace(/[。.]$/u, '')]))
        .digest('hex');
}

// Serialize only one person's edits at a time, including first capture where no
// row exists to lock. Work replay and content deduplication are different keys.
async function lockOwner(tx: Pick<QueryDatabase, 'execute'>, input: Owner) {
    if (!valid(input.organizationId) || !valid(input.userId)) invalid();
    const key = JSON.stringify(['knowledge_candidates', input.organizationId, input.userId]);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

async function locked(tx: Tx, input: ById) {
    const [row] = await tx
        .select()
        .from(candidates)
        .where(and(visible(tx, input), eq(candidates.id, input.id)))
        .for('update');
    if (!row) unavailable();
    return row;
}

function applicable(tx: Tx, input: Owner & { knowledgeModelId: string | null }) {
    // Personal directory entries can be removed independently of shared ones.
    // A detached model entry must never be recalled under a different model.
    const linked = tx
        .select({ id: bindings.id })
        .from(bindings)
        .where(
            and(
                eq(bindings.organizationId, input.organizationId),
                eq(bindings.userId, input.userId),
                eq(bindings.connectionId, candidates.connectionId),
                eq(bindings.knowledgeModelId, candidates.knowledgeModelId),
                eq(bindings.objectTarget, candidates.objectTarget),
                isNull(bindings.removedAt),
            ),
        );
    return and(
        visible(tx, input),
        eq(candidates.status, 'pending'),
        or(
            eq(candidates.scope, 'object'),
            input.knowledgeModelId ? and(eq(candidates.scope, 'model'), eq(candidates.knowledgeModelId, input.knowledgeModelId), exists(linked)) : undefined,
        ),
    );
}

function due() {
    return and(eq(candidates.muted, false), or(isNull(candidates.remindAfter), lte(candidates.remindAfter, sql`now()`)));
}

function analysisKey(input: Analysis) {
    return and(
        eq(decisions.organizationId, input.organizationId),
        eq(decisions.userId, input.userId),
        eq(decisions.workId, input.workId),
        eq(decisions.analysisId, input.analysisId),
        input.knowledgeModelId === null ? isNull(decisions.knowledgeModelId) : eq(decisions.knowledgeModelId, input.knowledgeModelId),
        sql`${decisions.createdAt} > now() - interval '24 hours'`,
    );
}

async function decisionFor(tx: Tx, input: Analysis): Promise<CandidateDecision | null> {
    const [row] = await tx
        .select({ candidate: candidates, choice: decisions.choice })
        .from(decisions)
        .innerJoin(candidates, and(eq(candidates.id, decisions.candidateId), eq(candidates.revision, decisions.revision)))
        .where(and(analysisKey(input), applicable(tx, input), or(ne(decisions.choice, 'pending'), due())));
    if (!row) return null;
    return {
        workId: input.workId,
        analysisId: input.analysisId,
        knowledgeModelId: input.knowledgeModelId,
        choice: row.choice,
        candidate: (await withSources(tx, [row.candidate]))[0],
    };
}

export class KnowledgeCandidateStore {
    constructor(private readonly db: QueryDatabase) {}

    async capture(input: Owner & CandidateCapture): Promise<Candidate> {
        const { organizationId, userId, sourceKey, origin, kind, impact } = input;
        if (!valid(sourceKey) || sourceKey.length > 1024) invalid();
        const text = clean(input.text);
        const preferenceKey = kind === 'preference' ? clean(input.preferenceKey ?? undefined) : null;
        const connectionId = kind === 'preference' ? null : input.connectionId;
        if (kind !== 'preference' && (!connectionId || (input.target && input.target.connectionId !== connectionId))) invalid();
        const target = connectionId ? (input.target ?? { connectionId, database: '', schema: null, table: null, objectType: 'connection' as const }) : null;
        const objectTarget = target ? address(target) : null;
        const sourceModelId = connectionId ? input.knowledgeModelId : null;
        const knowledgeModelId = kind === 'business' ? sourceModelId : null;
        const scope = kind === 'preference' ? 'personal' : kind === 'object' ? 'object' : knowledgeModelId ? 'model' : 'unassigned';
        // Keep the original fingerprint even after a correction. Preserve SQL
        // case, quoted identifiers and literal whitespace.
        const ruleHash = fingerprint(kind, preferenceKey, text);
        return this.db.transaction(async tx => {
            await lockOwner(tx, input);
            if (connectionId && !(await active(tx, { organizationId, userId, knowledgeModelId: sourceModelId }, connectionId))) unavailable();
            // A handoff identifies the assistant reply, which can contain several
            // queries. Deduplicate those changes by the full rule and scope below.
            if (!sourceKey.startsWith('handoff:')) {
                const [previous] = await tx
                    .select()
                    .from(candidates)
                    .where(and(owned(input), sourceFilter(tx, [sourceKey])))
                    .limit(1);
                if (previous) {
                    if (
                        previous.connectionId !== connectionId ||
                        (connectionId && !(await active(tx, { organizationId, userId, knowledgeModelId: previous.knowledgeModelId }, connectionId)))
                    )
                        unavailable();
                    return (await withSources(tx, [previous]))[0];
                }
            }
            const [existing] = await tx
                .select()
                .from(candidates)
                .where(
                    and(
                        owned(input),
                        or(
                            eq(candidates.ruleHash, ruleHash),
                            and(
                                eq(candidates.text, text),
                                eq(candidates.kind, kind),
                                preferenceKey ? eq(candidates.preferenceKey, preferenceKey) : isNull(candidates.preferenceKey),
                            ),
                        ),
                        eq(candidates.scope, scope),
                        connectionId ? eq(candidates.connectionId, connectionId) : isNull(candidates.connectionId),
                        objectTarget ? eq(candidates.objectTarget, objectTarget) : isNull(candidates.objectTarget),
                        knowledgeModelId ? eq(candidates.knowledgeModelId, knowledgeModelId) : isNull(candidates.knowledgeModelId),
                        kind === 'preference' ? ne(candidates.status, 'ignored') : undefined,
                    ),
                )
                .orderBy(desc(candidates.createdAt))
                .limit(1);
            const values = {
                organizationId,
                userId,
                connectionId,
                objectTarget,
                kind,
                scope,
                text,
                ruleHash,
                sourceModelId,
                knowledgeModelId,
                origin,
                impact,
                preferenceKey,
            } satisfies typeof candidates.$inferInsert;
            const row = existing ?? (await tx.insert(candidates).values(values).returning())[0];
            await tx.insert(sources).values({ candidateId: row.id, sourceKey }).onConflictDoNothing();
            if (!existing && sourceModelId && connectionId && target)
                await enroll(tx, { organizationId, userId, knowledgeModelId: sourceModelId }, connectionId, [target], 'personal');
            return (await withSources(tx, [row]))[0];
        });
    }

    async get(input: ById): Promise<Candidate | null> {
        const rows = await this.db
            .select()
            .from(candidates)
            .where(and(visible(this.db, input), eq(candidates.id, input.id)));
        return (await withSources(this.db, rows))[0] ?? null;
    }

    // Work never needs pending preferences, source messages or decision records.
    async appliedPreferences(input: Owner) {
        return this.db
            .select({ key: candidates.preferenceKey, text: candidates.text })
            .from(candidates)
            .where(and(owned(input), eq(candidates.kind, 'preference'), eq(candidates.scope, 'personal'), eq(candidates.status, 'applied')));
    }

    async list(input: List): Promise<Candidate[]> {
        const { connectionId, knowledgeModelId, sourceKeys, target, preferences } = input;
        if ((sourceKeys && !sourceKeys.length) || (target && connectionId && target.connectionId !== connectionId)) return [];
        const connection = connectionId ?? target?.connectionId;
        const rows = await this.db
            .select()
            .from(candidates)
            .where(
                and(
                    visible(this.db, input),
                    preferences ? inArray(candidates.status, ['pending', 'applied']) : eq(candidates.status, 'pending'),
                    preferences ? eq(candidates.kind, 'preference') : sourceKeys && preferences !== false ? undefined : ne(candidates.kind, 'preference'),
                    sourceKeys ? sourceFilter(this.db, sourceKeys) : undefined,
                    connection ? eq(candidates.connectionId, connection) : undefined,
                    target ? eq(candidates.objectTarget, address(target)) : undefined,
                    knowledgeModelId === undefined
                        ? undefined
                        : or(isNull(candidates.knowledgeModelId), knowledgeModelId ? eq(candidates.knowledgeModelId, knowledgeModelId) : undefined),
                ),
            )
            .orderBy(desc(candidates.createdAt), candidates.id);
        return withSources(this.db, rows);
    }

    async update(input: Owner & CandidateUpdate): Promise<Candidate> {
        return this.db.transaction(async tx => {
            await lockOwner(tx, input);
            const row = await locked(tx, input);
            if (row.revision !== input.expectedRevision || (row.status !== 'pending' && row.status !== 'applied')) conflict();
            const patch: Partial<typeof candidates.$inferInsert> = { revision: row.revision + 1 };
            switch (input.action) {
                case 'edit':
                    patch.text = clean(input.text);
                    patch.skipped = 0;
                    patch.remindAfter = null;
                    break;
                case 'ignore':
                case 'remove':
                    if (input.action === 'remove' && row.kind !== 'preference') invalid();
                    // A replay of the same message should not recreate a deleted preference.
                    // Keep only the source marker, dropping the private text and its digest.
                    if (row.kind === 'preference') {
                        patch.text = '';
                        patch.ruleHash = '';
                    }
                    patch.status = 'ignored';
                    break;
                case 'apply':
                    if (row.kind !== 'preference' || !row.preferenceKey || row.status !== 'pending') invalid();
                    await tx
                        .update(candidates)
                        .set({ status: 'ignored', text: '', ruleHash: '', revision: sql`${candidates.revision} + 1` })
                        .where(and(owned(input), eq(candidates.preferenceKey, row.preferenceKey), eq(candidates.status, 'applied')));
                    patch.status = 'applied';
                    if (input.text !== undefined) patch.text = clean(input.text);
                    break;
                case 'associate': {
                    const { organizationId, userId, knowledgeModelId } = input;
                    if (row.scope !== 'unassigned' || !row.objectTarget || !row.connectionId || !knowledgeModelId) invalid();
                    const owner = { organizationId, userId, knowledgeModelId };
                    if (!(await active(tx, owner, row.connectionId))) unavailable();
                    // The same correction can arrive with and without a selected
                    // model. Carry both histories to the destination without
                    // replacing a manual edit made to either candidate.
                    const [same] = await tx
                        .select()
                        .from(candidates)
                        .where(
                            and(
                                owned(input),
                                eq(candidates.scope, 'model'),
                                eq(candidates.knowledgeModelId, knowledgeModelId),
                                eq(candidates.connectionId, row.connectionId),
                                eq(candidates.objectTarget, row.objectTarget),
                                or(eq(candidates.text, row.text), row.revision === 1 ? eq(candidates.ruleHash, row.ruleHash) : undefined),
                            ),
                        )
                        .limit(1)
                        .for('update');
                    if (same) {
                        const refs = await tx.select().from(sources).where(eq(sources.candidateId, row.id));
                        if (refs.length)
                            await tx
                                .insert(sources)
                                .values(refs.map(ref => ({ candidateId: same.id, sourceKey: ref.sourceKey })))
                                .onConflictDoNothing();
                        await tx.delete(candidates).where(and(owned(input), eq(candidates.id, row.id)));
                        return (await withSources(tx, [same]))[0];
                    }
                    await enroll(tx, owner, row.connectionId, [{ connectionId: row.connectionId, ...row.objectTarget }], 'personal');
                    patch.scope = 'model';
                    patch.knowledgeModelId = knowledgeModelId;
                    break;
                }
                default:
                    invalid();
            }
            if (row.kind === 'preference' && patch.text) patch.ruleHash = fingerprint(row.kind, row.preferenceKey, patch.text);
            const rows = await tx
                .update(candidates)
                .set(patch)
                .where(and(owned(input), eq(candidates.id, row.id)))
                .returning();
            return (await withSources(tx, rows))[0];
        });
    }

    async match(input: Owner & { targets: KnowledgeTarget[]; knowledgeModelId: string | null }): Promise<Candidate[]> {
        if (!input.targets.length) return [];
        const targets = input.targets.map(target => and(eq(candidates.connectionId, target.connectionId), eq(candidates.objectTarget, address(target))));
        const rows = await this.db
            .select()
            .from(candidates)
            .where(and(applicable(this.db, input), due(), or(...targets)))
            .orderBy(asc(sql`${candidates.impact} = 'hint'`), desc(candidates.createdAt), candidates.id);
        return withSources(this.db, rows);
    }

    async decision(input: Analysis) {
        return decisionFor(this.db, input);
    }

    async offer(input: Analysis & Revision): Promise<CandidateDecision | null> {
        const { organizationId, userId, workId, analysisId, knowledgeModelId, id: candidateId, expectedRevision: revision } = input;
        if (!valid(workId) || !valid(analysisId)) invalid();
        return this.db.transaction(async tx => {
            await lockOwner(tx, input);
            const [eligible] = await tx
                .select({ id: candidates.id })
                .from(candidates)
                .where(and(eq(candidates.id, candidateId), eq(candidates.revision, revision), applicable(tx, input), due()))
                .for('update');
            if (!eligible) return null;
            // The primary key excludes candidate and model IDs: a second tool
            // or a model switch cannot reserve another reminder in this analysis.
            await tx.insert(decisions).values({ organizationId, userId, workId, analysisId, knowledgeModelId, candidateId, revision }).onConflictDoNothing();
            const decision = await decisionFor(tx, input);
            return decision?.candidate.id === candidateId ? decision : null;
        });
    }

    async choose(input: Analysis & Revision & { choice: CandidateChoice }): Promise<CandidateDecision | null> {
        return this.db.transaction(async tx => {
            await lockOwner(tx, input);
            const [row] = await tx
                .select()
                .from(candidates)
                .where(and(eq(candidates.id, input.id), eq(candidates.revision, input.expectedRevision), applicable(tx, input), due()))
                .for('update');
            if (!row) return null;
            const [chosen] = await tx
                .update(decisions)
                .set({ choice: input.choice })
                .where(and(analysisKey(input), eq(decisions.candidateId, row.id), eq(decisions.revision, row.revision), eq(decisions.choice, 'pending')))
                .returning({ id: decisions.candidateId });
            if (!chosen) return null;
            const skipped = input.choice === 'skip' ? row.skipped + 1 : 0;
            const cooldownDays = skipped < 2 ? 0 : Math.min(7, 2 ** (skipped - 2));
            await tx
                .update(candidates)
                .set({
                    muted: input.choice === 'mute',
                    skipped,
                    remindAfter: cooldownDays ? sql`now() + ${cooldownDays} * interval '1 day'` : null,
                })
                .where(and(owned(input), eq(candidates.id, row.id)));
            return decisionFor(tx, input);
        });
    }
}

// The caller owns the document transaction. The callback must use that same tx
// to commit its revision, so a failed write never consumes the private candidate.
export async function commitCandidateDocument(
    tx: Tx,
    input: Revision & { requestId: string; fingerprint: string },
    write: (candidate: Candidate) => Promise<Receipt>,
): Promise<Receipt> {
    const row = await locked(tx, input);
    if (!valid(input.requestId) || !valid(input.fingerprint) || row.kind === 'preference') invalid();
    const prior = row.receipt;
    if (prior && prior.requestId === input.requestId && prior.fingerprint === input.fingerprint && row.revision === input.expectedRevision + 1) {
        return { knowledgeModelId: prior.knowledgeModelId, sourceId: prior.sourceId, revision: prior.revision };
    }
    if (row.status !== 'pending' || row.revision !== input.expectedRevision) conflict();
    const receipt = await write((await withSources(tx, [row]))[0]);
    await tx
        .update(candidates)
        .set({
            status: 'documented',
            revision: row.revision + 1,
            receipt: { ...receipt, requestId: input.requestId, fingerprint: input.fingerprint },
        })
        .where(and(owned(input), eq(candidates.id, row.id)));
    return receipt;
}
