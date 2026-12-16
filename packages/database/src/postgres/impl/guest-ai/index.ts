import { and, eq, gt, gte, isNull, lt, or, sql } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';

import { guestAiCredentials as credentials, guestAiRequests as requests } from '../../schemas/guest-ai';

type Credential = typeof credentials.$inferInsert;
type Request = typeof requests.$inferInsert;
type Transaction = Parameters<Parameters<PostgresDBClient['transaction']>[0]>[0];
type Limits = {
    dailyTokens: number;
    requestsPerMinute: number;
    concurrency: number;
    networkDailyTokens: number;
    networkRequestsPerMinute: number;
};

const minute = 60_000;
const day = 24 * 60 * minute;

// All processes acquire the same ordered locks even before the first request
// exists. Different identities can share an installation or network.
async function lock(tx: Transaction, keys: string[]) {
    for (const key of keys.sort()) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'guest-ai:' + key}, 0))`);
    }
}

function validCredential(installation: string, tokenHash: string, now: Date) {
    return and(eq(credentials.tokenHash, tokenHash), eq(credentials.installation, installation), isNull(credentials.revokedAt), gt(credentials.expiresAt, now));
}

export class PostgresGuestAiRepository {
    private nextPruneAt = 0;

    constructor(private readonly db: PostgresDBClient) {}

    // Keep only a short window for revocation, deduplication and rate limits.
    // No dependency on a separate cleanup worker.
    private async pruneIfDue(now: Date) {
        if (now.getTime() < this.nextPruneAt) return;
        this.nextPruneAt = now.getTime() + 60 * minute;
        await this.prune(now);
    }

    async valid(installation: string, tokenHash: string, now = new Date()) {
        const [row] = await this.db
            .select({ expiresAt: credentials.expiresAt })
            .from(credentials)
            .where(validCredential(installation, tokenHash, now));
        return Boolean(row);
    }

    async revoke(installation: string, tokenHash: string, now = new Date()) {
        await this.db
            .update(credentials)
            .set({ revokedAt: now })
            .where(validCredential(installation, tokenHash, now));
    }

    async issue(input: Credential, previous?: string) {
        await this.pruneIfDue(input.createdAt);
        return this.db.transaction(async tx => {
            const { installation, network, createdAt } = input;
            await lock(tx, [installation, network]);
            const since = new Date(createdAt.getTime() - minute);
            const [stats] = await tx
                .select({
                    device: sql<number>`count(*) filter (where ${eq(credentials.installation, installation)})::int`,
                    source: sql<number>`count(*) filter (where ${eq(credentials.network, network)})::int`,
                })
                .from(credentials)
                .where(and(gte(credentials.createdAt, since), or(eq(credentials.installation, installation), eq(credentials.network, network))));
            // Keep revoked rows through expiry so rapid renewals count, too.
            if (stats.device >= 3 || stats.source >= 20) return 'rate';
            if (previous) {
                const [before] = await tx
                    .update(credentials)
                    .set({ revokedAt: createdAt })
                    .where(validCredential(installation, previous, createdAt))
                    .returning({ expiresAt: credentials.expiresAt });
                if (!before) return 'invalid';
            }
            await tx.insert(credentials).values(input);
            return 'ok';
        });
    }

    async reserve(input: Request, limits: Limits, credentialHash?: string) {
        await this.pruneIfDue(input.createdAt);
        return this.db.transaction(async tx => {
            const { installation, subject, network, createdAt } = input;
            await lock(tx, [subject, installation, network]);
            // The route can spend time parsing and validating the model request.
            // Do not dispatch on credentials revoked since the initial lookup.
            if (credentialHash) {
                const [row] = await tx
                    .select({ expiresAt: credentials.expiresAt })
                    .from(credentials)
                    .where(validCredential(installation, credentialHash, createdAt))
                    .for('share');
                if (!row) return { status: 'invalid' } as const;
            }
            const since = new Date(createdAt.getTime() - minute);
            const midnight = new Date(createdAt);
            midnight.setUTCHours(0, 0, 0, 0);
            const activeSince = new Date(createdAt.getTime() - 10 * minute);
            const active = and(isNull(requests.settledAt), gte(requests.createdAt, activeSince));
            const recent = gte(requests.createdAt, since);
            const today = gte(requests.createdAt, midnight);
            const user = eq(requests.subject, subject);
            const device = eq(requests.installation, installation);
            const source = eq(requests.network, network);
            const usage = (key: typeof user) => sql<number>`coalesce(sum(${requests.inputTokens} + ${requests.outputTokens}) filter (where ${and(key, today)}), 0)`.mapWith(Number);
            const [stats] = await tx
                .select({
                    user: usage(user),
                    device: usage(device),
                    source: usage(source),
                    userActive: sql<number>`count(*) filter (where ${and(user, active)})::int`,
                    deviceActive: sql<number>`count(*) filter (where ${and(device, active)})::int`,
                    userRecent: sql<number>`count(*) filter (where ${and(user, recent)})::int`,
                    deviceRecent: sql<number>`count(*) filter (where ${and(device, recent)})::int`,
                    sourceRecent: sql<number>`count(*) filter (where ${and(source, recent)})::int`,
                    duplicate: sql<boolean>`bool_or(${eq(requests.requestHash, input.requestHash)})`,
                })
                .from(requests)
                .where(and(gte(requests.createdAt, midnight < activeSince ? midnight : activeSince), or(user, device, source)));
            if (stats.duplicate) return { status: 'duplicate' } as const;
            const remaining = Math.min(limits.dailyTokens - Math.max(stats.user, stats.device), limits.networkDailyTokens - stats.source);
            if (remaining <= input.inputTokens) return { status: 'quota' } as const;
            if (Math.max(stats.userActive, stats.deviceActive) >= limits.concurrency) return { status: 'busy' } as const;
            if (Math.max(stats.userRecent, stats.deviceRecent) >= limits.requestsPerMinute || stats.sourceRecent >= limits.networkRequestsPerMinute) {
                return { status: 'rate' } as const;
            }

            // An abandoned call stops counting as concurrent after its lease,
            // but its provisional tokens remain charged until the UTC reset.
            const outputTokens = Math.min(input.outputTokens, remaining - input.inputTokens);
            const [row] = await tx
                .insert(requests)
                .values({ ...input, outputTokens })
                .onConflictDoNothing()
                .returning({ outputTokens: requests.outputTokens });
            if (!row) return { status: 'duplicate' } as const;
            return { status: 'ok', outputTokens: row.outputTokens } as const;
        });
    }

    async settle(requestHash: string, usage: Pick<Request, 'inputTokens' | 'outputTokens'>, now = new Date()) {
        await this.db
            .update(requests)
            .set({ ...usage, settledAt: now })
            .where(and(eq(requests.requestHash, requestHash), isNull(requests.settledAt)));
    }

    async prune(now = new Date()) {
        await this.db.delete(requests).where(lt(requests.createdAt, new Date(now.getTime() - 2 * day)));
        await this.db.delete(credentials).where(lt(credentials.expiresAt, now));
    }
}
