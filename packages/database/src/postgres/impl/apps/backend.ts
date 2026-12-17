import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';

import {
    appBackendAiGrants as aiGrants,
    appBackendPolicy as policies,
    appBackendAudit as audit,
    appBackendBindings as bindings,
    appBackendDocuments as docs,
    appBackendGrants as grants,
} from '../../schemas/app-backend';

type Scope = { organizationId: string; appId: string; connectionId: string; userId: string };
type Service = Pick<Scope, 'organizationId' | 'appId'> & { owner: string; service: string };
type Binding = typeof bindings.$inferSelect;
type Operation = Omit<typeof audit.$inferInsert, keyof Scope | 'id' | 'createdAt'>;
const MiB = 1024 * 1024;
const personal = (table: typeof docs | typeof audit | typeof aiGrants, scope: Scope) =>
    and(eq(table.organizationId, scope.organizationId), eq(table.appId, scope.appId), eq(table.connectionId, scope.connectionId), eq(table.userId, scope.userId));
const scopedService = (scope: Service) =>
    and(eq(bindings.organizationId, scope.organizationId), eq(bindings.appId, scope.appId), eq(bindings.owner, scope.owner), eq(bindings.service, scope.service));
const live = () => or(isNull(docs.expiresAt), gt(docs.expiresAt, new Date()));
// The empty user ID exclusively denotes shared configuration. Authenticated
// callers must have a real user ID, even if the current operation is shared.
function bucket(scope: Scope, shared: boolean) {
    const { organizationId, appId, connectionId, userId } = scope;
    if (!userId || !organizationId || !connectionId || !appId) throw new Error('FORBIDDEN');
    return { organizationId, appId, connectionId, userId: shared ? '' : userId };
}

export class AppBackendRepository {
    constructor(private readonly db: PostgresDBClient) {}

    async read(scope: Scope, shared: boolean, key: string) {
        const [entry] = await this.db
            .select({ document: docs.document, version: docs.version })
            .from(docs)
            .where(and(personal(docs, bucket(scope, shared)), eq(docs.key, key), live()));
        return { value: entry?.document.value ?? null, version: entry?.version ?? 0 };
    }

    async keys(scope: Scope, prefix: string) {
        const entries = await this.db
            .select({ key: docs.key })
            .from(docs)
            .where(and(personal(docs, bucket(scope, false)), live(), sql`starts_with(${docs.key}, ${prefix})`))
            .orderBy(docs.key);
        return entries.map(entry => entry.key);
    }

    async usage(scope: Scope, shared: boolean) {
        const [row] = await this.db
            .select({ total: sql<number>`coalesce(sum(${docs.bytes}), 0)::int` })
            .from(docs)
            .where(and(personal(docs, bucket(scope, shared)), live()));
        return row.total;
    }

    async write(scope: Scope, shared: boolean, key: string, value: unknown, options: { ttlMs?: number; expectedVersion?: number } = {}, signal?: AbortSignal) {
        const owner = bucket(scope, shared);
        const json = JSON.stringify(value);
        if (!json || !key || Buffer.byteLength(key) > 256 || key.includes('\0')) throw new Error('INVALID_REQUEST');
        if (options.ttlMs !== undefined && (shared || !Number.isSafeInteger(options.ttlMs) || options.ttlMs < 1 || options.ttlMs > 31536000000)) throw new Error('INVALID_REQUEST');
        const size = Buffer.byteLength(json);
        if (size > 256 * 1024) throw new Error('MESSAGE_TOO_LARGE');
        const bytes = size + Buffer.byteLength(key);
        const where = personal(docs, owner);
        return this.db.transaction(async tx => {
            // A row lock cannot serialize two simultaneous *new* keys. Use a
            // transaction lock per namespace on both PostgreSQL and PGlite.
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(owner)}, 0))`);
            signal?.throwIfAborted();
            const now = new Date();
            await tx.delete(docs).where(and(where, lte(docs.expiresAt, now)));
            const [stats] = await tx
                .select({
                    version: sql<number>`coalesce(max(${docs.version}) filter (where ${docs.key} = ${key}), 0)`,
                    others: sql<number>`count(*) filter (where ${docs.key} <> ${key})::int`,
                    total: sql<number>`coalesce(sum(${docs.bytes}) filter (where ${docs.key} <> ${key}), 0)::int`,
                })
                .from(docs)
                .where(where);
            if ((shared || options.expectedVersion !== undefined) && stats.version !== options.expectedVersion) throw new Error('CONFLICT');
            if (stats.total + bytes > (shared ? 1 : 10) * MiB || stats.others >= 4096) throw new Error('QUOTA_EXCEEDED');
            const version = stats.version + 1;
            const entry = { document: { value }, bytes, version, expiresAt: options.ttlMs ? new Date(+now + options.ttlMs) : null };
            await tx
                .insert(docs)
                .values({ ...owner, key, ...entry })
                .onConflictDoUpdate({ target: [docs.organizationId, docs.appId, docs.connectionId, docs.userId, docs.key], set: entry });
            signal?.throwIfAborted();
            return { value, version };
        });
    }

    async remove(scope: Scope, key: string, signal?: AbortSignal) {
        await this.db.transaction(async tx => {
            await tx.delete(docs).where(and(personal(docs, bucket(scope, false)), eq(docs.key, key)));
            signal?.throwIfAborted();
        });
    }

    async purge(scope: Scope, shared: boolean) {
        await this.db.delete(docs).where(personal(docs, bucket(scope, shared)));
    }

    async binding(scope: Service) {
        const [row] = await this.db.select().from(bindings).where(scopedService(scope));
        return row;
    }

    // Any destination, policy, or credential change gives this binding a
    // completely new ID. Existing approvals are removed in the same commit.
    async replace(scope: Service, expected: string | undefined, value?: Binding) {
        await this.db.transaction(async tx => {
            if (expected) {
                const [deleted] = await tx
                    .delete(bindings)
                    .where(and(scopedService(scope), eq(bindings.id, expected)))
                    .returning({ id: bindings.id });
                if (!deleted) throw new Error('CONFLICT');
            }
            if (value) {
                const [row] = await tx
                    .insert(bindings)
                    .values({ ...value, ...scope })
                    .onConflictDoNothing()
                    .returning({ id: bindings.id });
                if (!row) throw new Error('CONFLICT');
            }
        });
    }

    async grants(scope: Scope, bindingId: string) {
        const entries = await this.db
            .select({ user: grants.userId, id: grants.grantId })
            .from(grants)
            .where(and(eq(grants.bindingId, bindingId), eq(grants.connectionId, scope.connectionId), inArray(grants.userId, ['', scope.userId])));
        const consent = entries.find(row => row.user === scope.userId);
        return { granted: entries.some(row => row.user === ''), approved: !!consent, grantId: consent?.id };
    }

    async consent(scope: Scope, bindingId: string, action: 'grant' | 'approve' | 'withdraw' | 'revoke') {
        await this.db.transaction(async tx => {
            const [current] = await tx
                .select({ id: bindings.id })
                .from(bindings)
                .where(
                    and(
                        eq(bindings.id, bindingId),
                        eq(bindings.organizationId, scope.organizationId),
                        eq(bindings.appId, scope.appId),
                        inArray(bindings.owner, ['', scope.userId]),
                    ),
                )
                .for('update');
            if (!current) throw new Error('CONFLICT');
            const connection = and(eq(grants.bindingId, bindingId), eq(grants.connectionId, scope.connectionId));
            if (action === 'withdraw' || action === 'revoke') {
                await tx.delete(grants).where(action === 'revoke' ? connection : and(connection, eq(grants.userId, scope.userId)));
                return;
            }
            if (action === 'approve') {
                const [prior] = await tx
                    .select()
                    .from(grants)
                    .where(and(connection, eq(grants.userId, '')));
                if (!prior) throw new Error('FORBIDDEN');
            }
            await tx
                .insert(grants)
                .values({ bindingId, connectionId: scope.connectionId, userId: action === 'grant' ? '' : scope.userId })
                .onConflictDoNothing();
        });
    }

    async aiGrant(scope: Scope, policy: string) {
        const [row] = await this.db
            .select({ id: aiGrants.id, maxCandidates: aiGrants.maxCandidates })
            .from(aiGrants)
            .where(and(personal(aiGrants, bucket(scope, false)), eq(aiGrants.policy, policy)));
        return row;
    }

    async approveAi(scope: Scope, policy: string, maxCandidates: number) {
        await this.db
            .insert(aiGrants)
            .values({ ...bucket(scope, false), policy, maxCandidates })
            .onConflictDoUpdate({
                target: [aiGrants.organizationId, aiGrants.appId, aiGrants.connectionId, aiGrants.userId, aiGrants.policy],
                set: { maxCandidates: sql`greatest(${aiGrants.maxCandidates}, ${maxCandidates})` },
            });
    }

    async revokeAi(scope: Scope) {
        await this.db.delete(aiGrants).where(personal(aiGrants, bucket(scope, false)));
    }

    async policy({ organizationId, appId }: Pick<Scope, 'organizationId' | 'appId'>) {
        const [row] = await this.db
            .select()
            .from(policies)
            .where(and(eq(policies.organizationId, organizationId), eq(policies.appId, appId)));
        return row;
    }
    async configurePolicy({ organizationId, appId }: Pick<Scope, 'organizationId' | 'appId'>, enabled: boolean, approved: string[], expectedRevision: string | null) {
        const changes = { enabled, approved, revision: randomUUID() };
        const result =
            expectedRevision === null
                ? await this.db
                      .insert(policies)
                      .values({ organizationId, appId, ...changes })
                      .onConflictDoNothing()
                      .returning({ id: policies.revision })
                : await this.db
                      .update(policies)
                      .set(changes)
                      .where(and(eq(policies.organizationId, organizationId), eq(policies.appId, appId), eq(policies.revision, expectedRevision)))
                      .returning({ id: policies.revision });
        if (!result.length) throw Error('CONFLICT');
    }

    async uninstall(appId: string, filter: { organizationId?: string; userId?: string } = {}) {
        await this.db.transaction(async tx => {
            await tx
                .delete(aiGrants)
                .where(
                    and(
                        eq(aiGrants.appId, appId),
                        filter.organizationId === undefined ? undefined : eq(aiGrants.organizationId, filter.organizationId),
                        filter.userId === undefined ? undefined : eq(aiGrants.userId, filter.userId),
                    ),
                );
            if (!filter.userId)
                await tx
                    .delete(policies)
                    .where(and(eq(policies.appId, appId), filter.organizationId === undefined ? undefined : eq(policies.organizationId, filter.organizationId)));
            await tx
                .delete(bindings)
                .where(
                    and(
                        eq(bindings.appId, appId),
                        filter.organizationId === undefined ? undefined : eq(bindings.organizationId, filter.organizationId),
                        eq(bindings.owner, filter.userId ?? ''),
                    ),
                );
        });
    }

    async audit(scope: Scope, event: Operation) {
        const { requestId, method, bytes, durationMs, target, code } = event;
        await this.db.insert(audit).values({ ...bucket(scope, false), id: randomUUID(), requestId, method, bytes, durationMs, target, code });
    }

    activity(scope: Scope) {
        return this.db
            .select({ createdAt: audit.createdAt, method: audit.method, code: audit.code, bytes: audit.bytes, durationMs: audit.durationMs, target: audit.target })
            .from(audit)
            .where(personal(audit, bucket(scope, false)))
            .orderBy(desc(audit.createdAt))
            .limit(50);
    }
}
