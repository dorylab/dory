import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { SharedEditingState, ReaderHistory } from '@dory/shared/types/report-grant';
import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';

import { user } from '../../schemas/auth-schema';
import { chatSessions } from '../../schemas/chat';
import { organizationMembers } from '../../schemas/organizations/organization-members';
import { reportShareEvents, reportShares, shareReaderStates, workShares } from '../../schemas/report-shares';
import { workDocuments, workDocumentVersions } from '../../schemas/work-documents';
import { historyOwner } from '../organization/history-access';

type Target = { userId: string; organizationId: string; documentId: string };
type Snapshot = Omit<typeof reportShares.$inferInsert, 'id' | 'createdAt' | 'revokedAt'>;
const summary = {
    id: reportShares.id,
    kind: reportShares.kind,
    title: reportShares.title,
    layout: reportShares.layout,
    version: reportShares.version,
    createdAt: reportShares.createdAt,
    expiresAt: reportShares.expiresAt,
    origin: reportShares.origin,
    protected: sql<boolean>`${reportShares.passwordHash} is not null`,
    grantRevision: reportShares.grantRevision,
    actions: sql<string[]>`coalesce(${reportShares.grantConfig}->'actions', '[]'::jsonb)`,
    role: sql<string>`coalesce(${reportShares.grantConfig}->>'role','viewer')`,
    follow: sql<boolean>`coalesce(${reportShares.grantConfig}->>'follow','false')::boolean`,
    dynamic: sql<boolean>`${reportShares.grantConfig}->'viewers' is not null`,
};
const revoked = () => ({ revokedAt: new Date(), html: '', passwordHash: null, encryptedToken: null, grantConfig: {} });
const childOf = (grantId: string) => sql`${reportShares.grantConfig}->>'parentId' = ${grantId}`;
type Managed = Target & { parentId: string; actorId: string };
const delegated = (input: Managed) => and(owned(input), childOf(input.parentId), sql`${reportShares.grantConfig}->>'delegatedBy' = ${input.actorId}`);
const active = () => and(isNull(reportShares.revokedAt), gt(reportShares.expiresAt, sql`now()`));
const owned = (input: Target) => and(eq(reportShares.organizationId, input.organizationId), eq(reportShares.userId, input.userId), eq(reportShares.documentId, input.documentId));

export class PostgresReportSharesRepository {
    constructor(private readonly db: PostgresDBClient) {}

    async member(organizationId: string, email: string) {
        const matches = await this.db
            .select({ id: organizationMembers.id, userId: organizationMembers.userId })
            .from(organizationMembers)
            .innerJoin(user, eq(user.id, organizationMembers.userId))
            .where(
                and(
                    eq(organizationMembers.organizationId, organizationId),
                    or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                    sql`lower(${user.email}) = lower(${email})`,
                ),
            )
            .limit(2);
        return matches.length === 1 ? matches[0] : null;
    }

    async create(input: Snapshot, parentRevision?: number) {
        return this.db.transaction(async tx => {
            const [source] = await tx
                .select({ id: workDocuments.id })
                .from(workDocuments)
                .innerJoin(workDocumentVersions, eq(workDocumentVersions.documentId, workDocuments.id))
                .where(
                    and(
                        eq(workDocuments.id, input.documentId),
                        historyOwner(workDocuments, input.userId),
                        eq(workDocuments.organizationId, input.organizationId),
                        isNull(workDocuments.archivedAt),
                        eq(workDocumentVersions.revision, input.revision),
                        eq(workDocumentVersions.status, 'ready'),
                    ),
                )
                .for('update', { of: workDocuments });
            if (!source) throw new DatabaseError('Report unavailable.', 404);
            if (input.grantConfig?.parentId) {
                if (!parentRevision || !input.grantConfig.delegatedBy) throw new DatabaseError('Grant unavailable.', 403);
                const [parent] = await tx
                    .select({ kind: reportShares.kind, config: reportShares.grantConfig, expiresAt: reportShares.expiresAt })
                    .from(reportShares)
                    .where(
                        and(
                            owned(input),
                            eq(reportShares.id, input.grantConfig.parentId),
                            eq(reportShares.grantRevision, parentRevision),
                            eq(reportShares.revision, input.revision),
                            eq(reportShares.layout, input.layout),
                            active(),
                        ),
                    )
                    .for('share');
                if (
                    !parent ||
                    parent.config.parentId ||
                    input.expiresAt > parent.expiresAt ||
                    !parent.config.actions?.includes(input.kind === 'member' ? 'delegate' : input.kind === 'link' ? 'external' : 'embed') ||
                    input.grantConfig.actions?.some(action => !parent.config.actions?.includes(action))
                )
                    throw new DatabaseError('Grant unavailable.', 403);
            }
            const [created] = await tx.insert(reportShares).values(input).returning(summary);
            return created;
        });
    }

    async list(input: Target) {
        return this.db
            .select({ ...summary, email: user.email })
            .from(reportShares)
            .leftJoin(organizationMembers, eq(reportShares.memberId, organizationMembers.id))
            .leftJoin(user, eq(organizationMembers.userId, user.id))
            .where(and(owned(input), active()))
            .orderBy(desc(reportShares.createdAt));
    }

    async revoke(input: Target & { shareId: string }) {
        await this.db.transaction(async tx => {
            const [parent] = await tx
                .update(reportShares)
                .set(revoked())
                .where(and(owned(input), eq(reportShares.id, input.shareId), isNull(reportShares.revokedAt)))
                .returning({ id: reportShares.id });
            if (parent)
                await tx
                    .update(reportShares)
                    .set(revoked())
                    .where(and(owned(input), childOf(parent.id), isNull(reportShares.revokedAt)));
        });
    }
    async listDelegated(input: Managed) {
        return this.db
            .select({ id: reportShares.id, kind: reportShares.kind, origin: reportShares.origin, email: user.email, expiresAt: reportShares.expiresAt })
            .from(reportShares)
            .leftJoin(organizationMembers, eq(reportShares.memberId, organizationMembers.id))
            .leftJoin(user, eq(organizationMembers.userId, user.id))
            .where(and(delegated(input), active()))
            .orderBy(desc(reportShares.createdAt));
    }
    async revokeDelegated(input: Managed & { shareId: string }) {
        const [result] = await this.db
            .update(reportShares)
            .set(revoked())
            .where(and(delegated(input), eq(reportShares.id, input.shareId), active()))
            .returning({ id: reportShares.id });
        if (!result) throw new DatabaseError('Grant unavailable.', 403);
    }
    async isSharedRevision(shareId: string, revision: number) {
        const [result] = await this.db
            .select({ id: reportShareEvents.id })
            .from(reportShareEvents)
            .where(and(eq(reportShareEvents.shareId, shareId), eq(reportShareEvents.operation, 'edit'), eq(reportShareEvents.savedRevision, revision)))
            .limit(1);
        return Boolean(result);
    }

    resolve(tokenHash: string) {
        return this.findGrant({ tokenHash });
    }

    async findGrant(input: { tokenHash: string } | { shareId: string; organizationId: string }) {
        const key =
            'tokenHash' in input ? eq(reportShares.tokenHash, input.tokenHash) : and(eq(reportShares.id, input.shareId), eq(reportShares.organizationId, input.organizationId));
        const [grant] = await this.db.select({ userId: reportShares.userId, organizationId: reportShares.organizationId }).from(reportShares).where(and(key, active()));
        if (!grant) return null;
        const [row] = await this.db
            .select({
                ...summary,
                documentId: reportShares.documentId,
                revision: reportShares.revision,
                grantConfig: reportShares.grantConfig,
                tokenHash: reportShares.tokenHash,
                encryptedToken: reportShares.encryptedToken,
                passwordHash: reportShares.passwordHash,
                recipient: organizationMembers.userId,
            })
            .from(reportShares)
            .innerJoin(workDocuments, eq(workDocuments.id, reportShares.documentId))
            .leftJoin(
                organizationMembers,
                and(
                    eq(reportShares.memberId, organizationMembers.id),
                    eq(organizationMembers.organizationId, grant.organizationId),
                    or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                ),
            )
            .where(and(key, active(), eq(workDocuments.organizationId, grant.organizationId), historyOwner(workDocuments, grant.userId), isNull(workDocuments.archivedAt)));
        return row ? { ...row, ...grant } : null;
    }

    async updateGrant(input: Target & { shareId: string; grantRevision: number }, patch: Partial<Pick<Snapshot, 'tokenHash' | 'grantConfig' | 'encryptedToken'>>) {
        return this.db.transaction(async tx => {
            const [changed] = await tx
                .update(reportShares)
                .set({ ...patch, grantRevision: sql`${reportShares.grantRevision} + 1` })
                .where(and(owned(input), eq(reportShares.id, input.shareId), eq(reportShares.grantRevision, input.grantRevision), active()))
                .returning(summary);
            if (!changed) throw new DatabaseError('Publication changed.', 409);
            if (patch.grantConfig) {
                // Removing a delegation right is permanent for the grants that depended on it.
                const actions = patch.grantConfig.actions ?? [];
                if (!actions.includes('ask')) {
                    await tx.update(shareReaderStates).set({ questions: [] }).where(eq(shareReaderStates.shareId, input.shareId));
                }
                const withdrawn = or(
                    !actions.includes('delegate') ? eq(reportShares.kind, 'member') : undefined,
                    !actions.includes('external') ? eq(reportShares.kind, 'link') : undefined,
                    !actions.includes('embed') ? eq(reportShares.kind, 'embed') : undefined,
                    sql`not (coalesce(${reportShares.grantConfig}->'actions','[]'::jsonb) <@ ${JSON.stringify(actions)}::jsonb)`,
                );
                await tx
                    .update(reportShares)
                    .set(revoked())
                    .where(and(owned(input), childOf(input.shareId), withdrawn, active()));
            }
            return changed;
        });
    }

    async recordEvent(event: typeof reportShareEvents.$inferInsert) {
        await this.db.insert(reportShareEvents).values(event);
    }

    async events(shareId: string) {
        return this.db
            .select({
                operation: reportShareEvents.operation,
                actor: user.name,
                createdAt: reportShareEvents.createdAt,
                baseRevision: reportShareEvents.baseRevision,
                savedRevision: reportShareEvents.savedRevision,
            })
            .from(reportShareEvents)
            .leftJoin(user, eq(reportShareEvents.actorId, user.id))
            .where(eq(reportShareEvents.shareId, shareId))
            .orderBy(desc(reportShareEvents.createdAt))
            .limit(30);
    }

    async inbox(owner: Pick<Target, 'organizationId' | 'userId'>, withReaderWork = false) {
        const referenced = this.db
            .select({ id: shareReaderStates.shareId })
            .from(shareReaderStates)
            .where(
                and(
                    eq(shareReaderStates.userId, owner.userId),
                    sql`jsonb_typeof(${shareReaderStates.questions}->'works') = 'array' and ${shareReaderStates.questions}->'works' <> '[]'::jsonb`,
                ),
            );
        const reader = and(
            eq(organizationMembers.userId, owner.userId),
            eq(organizationMembers.organizationId, owner.organizationId),
            or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
        );
        const reports = await this.db
            .select({ id: reportShares.id })
            .from(reportShares)
            .leftJoin(organizationMembers, eq(reportShares.memberId, organizationMembers.id))
            .where(
                and(
                    eq(reportShares.organizationId, owner.organizationId),
                    active(),
                    withReaderWork ? inArray(reportShares.id, referenced) : undefined,
                    or(eq(reportShares.kind, 'organization'), and(eq(reportShares.kind, 'member'), reader)),
                ),
            )
            .orderBy(desc(reportShares.createdAt));
        const works = await this.db
            .select({ id: workShares.id })
            .from(workShares)
            .leftJoin(organizationMembers, eq(workShares.memberId, organizationMembers.id))
            .where(
                and(
                    eq(workShares.organizationId, owner.organizationId),
                    withReaderWork ? inArray(workShares.id, referenced) : undefined,
                    gt(workShares.expiresAt, sql`now()`),
                    or(isNull(workShares.memberId), reader),
                ),
            )
            .orderBy(desc(workShares.createdAt));
        return { reports, works };
    }

    async createWorkShare(input: typeof workShares.$inferInsert) {
        return this.db.transaction(async tx => {
            const [chat] = await tx
                .select({ id: chatSessions.id })
                .from(chatSessions)
                .where(
                    and(
                        eq(chatSessions.id, input.chatId),
                        eq(chatSessions.organizationId, input.organizationId),
                        historyOwner(chatSessions, input.userId),
                        isNull(chatSessions.archivedAt),
                        eq(chatSessions.type, 'global'),
                    ),
                )
                .for('share');
            if (!chat) throw new DatabaseError('Work unavailable.', 404);
            const [row] = await tx.insert(workShares).values(input).returning({ id: workShares.id });
            return row;
        });
    }

    async listWorkShares(input: Pick<Target, 'organizationId' | 'userId'> & { chatId: string }) {
        return this.db
            .select({ id: workShares.id, title: workShares.title, email: user.email })
            .from(workShares)
            .leftJoin(organizationMembers, eq(workShares.memberId, organizationMembers.id))
            .leftJoin(user, eq(user.id, organizationMembers.userId))
            .where(
                and(
                    eq(workShares.userId, input.userId),
                    eq(workShares.organizationId, input.organizationId),
                    eq(workShares.chatId, input.chatId),
                    gt(workShares.expiresAt, sql`now()`),
                ),
            )
            .orderBy(desc(workShares.createdAt));
    }

    async revokeWorkShare(input: Pick<Target, 'organizationId' | 'userId'> & { chatId: string; shareId: string }) {
        await this.db
            .delete(workShares)
            .where(
                and(
                    eq(workShares.userId, input.userId),
                    eq(workShares.organizationId, input.organizationId),
                    eq(workShares.chatId, input.chatId),
                    eq(workShares.id, input.shareId),
                ),
            );
    }

    async workShare(input: Pick<Target, 'organizationId' | 'userId'> & { shareId: string }) {
        const [row] = await this.db
            .select({
                id: workShares.id,
                userId: workShares.userId,
                title: workShares.title,
                entries: workShares.entries,
                ask: workShares.ask,
                expiresAt: workShares.expiresAt,
                chatId: workShares.chatId,
            })
            .from(workShares)
            .leftJoin(organizationMembers, eq(workShares.memberId, organizationMembers.id))
            .where(
                and(
                    eq(workShares.organizationId, input.organizationId),
                    eq(workShares.id, input.shareId),
                    gt(workShares.expiresAt, sql`now()`),
                    or(
                        isNull(workShares.memberId),
                        and(
                            eq(organizationMembers.organizationId, input.organizationId),
                            eq(organizationMembers.userId, input.userId),
                            or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                        ),
                    ),
                ),
            );
        return row ?? null;
    }

    async readerState(shareId: string, userId: string) {
        const [row] = await this.db
            .select({ draft: shareReaderStates.draft, questions: shareReaderStates.questions })
            .from(shareReaderStates)
            .where(and(eq(shareReaderStates.shareId, shareId), eq(shareReaderStates.userId, userId)));
        return row ?? { draft: null, questions: [] };
    }

    /** Serialize writes with withdrawal. A request finishing after revocation cannot resurrect deleted private state. */
    async saveReaderState(
        shareId: string,
        userId: string,
        state: { draft?: SharedEditingState | null; questions?: ReaderHistory },
        grantRevision?: number,
        expectedHistory?: ReaderHistory,
    ) {
        return this.db.transaction(async tx => {
            const [grant] = await tx
                .select({
                    organizationId: reportShares.organizationId,
                    memberId: reportShares.memberId,
                    kind: reportShares.kind,
                    revision: reportShares.grantRevision,
                    config: reportShares.grantConfig,
                })
                .from(reportShares)
                .where(and(eq(reportShares.id, shareId), active()))
                .for('share');
            const denied = () => new DatabaseError('Share unavailable.', 403);
            let source: { organizationId: string; memberId: string | null };
            if (grant) {
                if (
                    !['member', 'organization'].includes(grant.kind) ||
                    grant.revision !== grantRevision ||
                    (state.questions && !grant.config.actions?.includes('ask')) ||
                    (state.draft !== undefined && !grant.config.actions?.includes('edit'))
                )
                    throw denied();
                source = grant;
            } else {
                if (grantRevision !== undefined || state.draft !== undefined || !state.questions) throw denied();
                const [work] = await tx
                    .select({ organizationId: workShares.organizationId, memberId: workShares.memberId })
                    .from(workShares)
                    .where(and(eq(workShares.id, shareId), eq(workShares.ask, true), gt(workShares.expiresAt, sql`now()`)))
                    .for('share');
                if (!work) throw denied();
                source = work;
            }
            const [member] = await tx
                .select({ id: organizationMembers.id })
                .from(organizationMembers)
                .where(
                    and(
                        eq(organizationMembers.organizationId, source.organizationId),
                        eq(organizationMembers.userId, userId),
                        or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                    ),
                )
                .for('share');
            if (!member || (source.memberId && source.memberId !== member.id)) throw denied();
            const [changed] = await tx
                .insert(shareReaderStates)
                .values({ shareId, userId, ...state })
                .onConflictDoUpdate({
                    target: [shareReaderStates.shareId, shareReaderStates.userId],
                    set: state,
                    setWhere: expectedHistory ? sql`${shareReaderStates.questions} = ${JSON.stringify(expectedHistory)}::jsonb` : undefined,
                })
                .returning({ id: shareReaderStates.shareId });
            if (!changed) throw new DatabaseError('Work changed. Review before saving.', 409);
        });
    }

    /** Reserve a verification before slow password hashing, atomically across all web workers. */
    async claimPasswordCheck(tokenHash: string) {
        const reset = sql`(${reportShares.attemptWindow} is null or ${reportShares.attemptWindow} <= now() - interval '1 minute')`;
        const [row] = await this.db
            .update(reportShares)
            .set({
                attempts: sql`case when ${reset} then 1 else ${reportShares.attempts} + 1 end`,
                attemptWindow: sql`case when ${reset} then now() else ${reportShares.attemptWindow} end`,
            })
            .where(and(eq(reportShares.tokenHash, tokenHash), active(), or(reset, sql`${reportShares.attempts} < 5`)))
            .returning({ id: reportShares.id });
        return Boolean(row);
    }

    /** Called only after authorization. Recheck expiry and revocation before releasing bytes. */
    async readSnapshot(tokenHash: string, verifiedPassword: boolean, grantRevision: number) {
        const predicate = and(eq(reportShares.tokenHash, tokenHash), eq(reportShares.grantRevision, grantRevision), active());
        const fields = { html: reportShares.html };
        const [row] = verifiedPassword
            ? await this.db.update(reportShares).set({ attempts: 0, attemptWindow: null }).where(predicate).returning(fields)
            : await this.db
                  .select(fields)
                  .from(reportShares)
                  .where(and(predicate, isNull(reportShares.passwordHash)));
        return row?.html;
    }
}
