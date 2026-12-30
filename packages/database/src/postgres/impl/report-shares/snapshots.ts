import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { newEntityId } from '@dory/shared/id';
import type { ReportShareSnapshotV1 } from '@dory/shared/types/report-snapshot';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import { user } from '../../schemas/auth-schema';
import { organizationMembers } from '../../schemas/organizations/organization-members';
import { reportShareOperations as operations, reportShares as shares } from '../../schemas/report-shares';
import { workDocuments } from '../../schemas/work-documents';
import { historyOwner } from '../organization/history-access';
import { lockReportSource, type ShareOwner } from './source';

export const summary = {
    id: shares.id,
    kind: shares.kind,
    title: shares.title,
    layout: shares.layout,
    version: shares.version,
    createdAt: shares.createdAt,
    expiresAt: shares.expiresAt,
    origin: shares.origin,
    protected: sql<boolean>`${shares.passwordHash} is not null`,
    grantRevision: shares.grantRevision,
    actions: sql<string[]>`coalesce(${shares.grantConfig}->'actions', '[]'::jsonb)`,
    role: sql<string>`coalesce(${shares.grantConfig}->>'role','viewer')`,
    follow: sql<boolean>`coalesce(${shares.grantConfig}->>'follow','false')::boolean`,
    dynamic: sql<boolean>`${shares.grantConfig}->'viewers' is not null`,
};
export const active = () => and(isNull(shares.revokedAt), gt(shares.expiresAt, sql`now()`));
export const revoked = () => ({ revokedAt: new Date(), snapshot: null, html: '', passwordHash: null, encryptedToken: null, grantConfig: {} });

type Source = typeof operations.$inferSelect.sourceKind;
type Operation = ShareOwner & { operationId: string; sourceKind: Source };
type CreateSnapshot = Omit<typeof shares.$inferInsert, 'sourceKind' | 'id' | 'createdAt' | 'revokedAt' | 'documentId' | 'kind' | 'snapshot'> & {
    operationId: string;
    digest: string;
    snapshot: ReportShareSnapshotV1;
    kind: 'member' | 'link';
} & ({ sourceKind: 'web_snapshot'; documentId: string } | { sourceKind: 'desktop_snapshot'; documentId: null });

const operationKey = (input: Operation) =>
    and(eq(operations.organizationId, input.organizationId), eq(operations.userId, input.userId), eq(operations.operationId, input.operationId));
const sentBy = (owner: ShareOwner & { sourceKind?: Source }) =>
    and(
        eq(shares.organizationId, owner.organizationId),
        eq(shares.userId, owner.userId),
        owner.sourceKind ? eq(shares.sourceKind, owner.sourceKind) : inArray(shares.sourceKind, ['web_snapshot', 'desktop_snapshot']),
    );

function operationStatus(row: typeof operations.$inferSelect) {
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return 'expired';
    return row.terminatedAt ? 'revoked' : 'active';
}

export class ReportSnapshotRepository {
    constructor(protected readonly db: PostgresDBClient) {}

    async createSnapshot(input: CreateSnapshot) {
        const { organizationId, userId, sourceKind, operationId, digest, expiresAt } = input;
        const config = input.grantConfig;
        if (
            !digest ||
            !operationId ||
            !config?.actions ||
            config.actions.some(action => action !== 'download' && !(action === 'ask' && input.kind === 'member')) ||
            config.parentId ||
            config.follow ||
            config.allowFilter ||
            config.simulationId ||
            config.viewers
        )
            throw new DatabaseError('Invalid snapshot grant.', 400);
        return this.db.transaction(async tx => {
            if (input.sourceKind === 'web_snapshot') await lockReportSource(tx, input);
            const shareId = newEntityId();
            // A competing upload or an early withdrawal may already own this operation.
            // Reserve before writing the snapshot; both inserts commit or roll back together.
            const [reservation] = await tx
                .insert(operations)
                .values({ organizationId, userId, operationId, sourceKind, digest, shareId, expiresAt })
                .onConflictDoNothing({ target: [operations.organizationId, operations.userId, operations.operationId] })
                .returning({ shareId: operations.shareId });
            if (!reservation) {
                const [prior] = await tx.select().from(operations).where(operationKey(input));
                if (!prior || prior.sourceKind !== sourceKind) throw new DatabaseError('Operation conflict.', 409);
                if (operationStatus(prior) !== 'active' || !prior.shareId) throw new DatabaseError('Operation terminated.', 410);
                if (prior.digest !== digest) throw new DatabaseError('Operation conflict.', 409);
                return { shareId: prior.shareId };
            }
            if (input.kind === 'member') {
                const [recipient] = await tx
                    .select({ id: organizationMembers.id })
                    .from(organizationMembers)
                    .where(
                        and(
                            eq(organizationMembers.id, input.memberId ?? ''),
                            eq(organizationMembers.organizationId, organizationId),
                            or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                        ),
                    )
                    .for('share');
                if (!recipient) throw new DatabaseError('Recipient unavailable.', 403);
            }
            await tx.insert(shares).values({
                id: shareId,
                organizationId,
                userId,
                sourceKind,
                expiresAt,
                documentId: input.documentId,
                revision: input.revision,
                version: input.version,
                layout: input.layout,
                title: input.title,
                kind: input.kind,
                memberId: input.memberId,
                tokenHash: input.tokenHash,
                encryptedToken: input.encryptedToken,
                passwordHash: input.passwordHash,
                grantConfig: { role: 'viewer', actions: config.actions, locale: config.locale },
                snapshot: input.snapshot,
                html: input.html,
            });
            return { shareId };
        });
    }

    async operation(input: Operation) {
        const [row] = await this.db
            .select()
            .from(operations)
            .where(and(operationKey(input), eq(operations.sourceKind, input.sourceKind)));
        return row ? { state: operationStatus(row), shareId: row.shareId } : null;
    }

    async revokeOperation(input: Operation) {
        await this.db.transaction(async tx => {
            const { organizationId, userId, operationId, sourceKind } = input;
            await tx
                .insert(operations)
                .values({ organizationId, userId, operationId, sourceKind, terminatedAt: new Date() })
                .onConflictDoNothing({ target: [operations.organizationId, operations.userId, operations.operationId] });
            const [row] = await tx.select().from(operations).where(operationKey(input));
            if (!row || row.sourceKind !== sourceKind) throw new DatabaseError('Operation conflict.', 409);
            if (row.terminatedAt || !row.shareId) return;
            // The trigger records termination even when another actor revokes or removes the grant.
            await tx
                .update(shares)
                .set(revoked())
                .where(and(sentBy(input), eq(shares.id, row.shareId), isNull(shares.revokedAt)));
        });
    }

    async sent(input: ShareOwner & { documentId?: string; sourceKind?: Source }) {
        return (
            this.db
                .select({
                    ...summary,
                    email: user.email,
                    sourceKind: shares.sourceKind,
                    revokedAt: shares.revokedAt,
                    documentId: shares.documentId,
                    operationId: operations.operationId,
                    sourceAvailable: sql<boolean>`${or(eq(shares.sourceKind, 'desktop_snapshot'), isNotNull(workDocuments.id))}`,
                })
                .from(shares)
                .innerJoin(operations, eq(operations.shareId, shares.id))
                // Retain blocked entries for withdrawal without exposing recipient or grant details.
                .leftJoin(
                    workDocuments,
                    and(
                        eq(workDocuments.id, shares.documentId),
                        eq(workDocuments.organizationId, input.organizationId),
                        historyOwner(workDocuments, input.userId),
                        isNull(workDocuments.archivedAt),
                    ),
                )
                .leftJoin(
                    organizationMembers,
                    and(
                        eq(shares.memberId, organizationMembers.id),
                        eq(organizationMembers.organizationId, shares.organizationId),
                        or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                    ),
                )
                .leftJoin(user, eq(organizationMembers.userId, user.id))
                .where(and(sentBy(input), input.documentId !== undefined ? eq(shares.documentId, input.documentId) : undefined))
                .orderBy(desc(shares.createdAt))
        );
    }

    async revokeSent(input: ShareOwner & { shareId: string; sourceKind?: Source }) {
        const target = and(sentBy(input), eq(shares.id, input.shareId));
        const [changed] = await this.db
            .update(shares)
            .set(revoked())
            .where(and(target, isNull(shares.revokedAt)))
            .returning({ id: shares.id });
        if (!changed && !(await this.db.select({ id: shares.id }).from(shares).where(target)).length) throw new DatabaseError('Share unavailable.', 404);
    }

    /** Private member questions can only reference the authorized display projection. */
    async readProjection(tokenHash: string, grantRevision: number) {
        const [row] = await this.db
            .select({ snapshot: shares.snapshot })
            .from(shares)
            .where(and(eq(shares.tokenHash, tokenHash), eq(shares.grantRevision, grantRevision), active(), eq(shares.kind, 'member'), isNull(shares.passwordHash)));
        return row?.snapshot ?? null;
    }

    async cleanupExpired() {
        // Limit each pass so cleanup cannot monopolize the database or block other workers.
        return this.db.transaction(async tx => {
            const due = await tx
                .select({ id: shares.id })
                .from(shares)
                .where(and(isNull(shares.revokedAt), lte(shares.expiresAt, sql`now()`)))
                .orderBy(asc(shares.expiresAt))
                .limit(100)
                .for('update', { skipLocked: true });
            if (due.length)
                await tx
                    .update(shares)
                    .set(revoked())
                    .where(
                        inArray(
                            shares.id,
                            due.map(row => row.id),
                        ),
                    );
            return due.length === 100;
        });
    }
}
