import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import type { MemoryHistoryRow } from '@dory/database/postgres/impl/knowledge';
import { z } from 'zod';
import type { ActionContext, ActionResult } from '@/lib/copilot/action/types';
import { memoryFeatures } from './features';

const id = z.string().min(1).max(512);
const proof = z.strictObject({
    kind: z.literal('copilot-sql-v1'),
    organizationId: id,
    userId: id,
    connectionId: id,
    tabId: id,
    database: id.nullable(),
    schema: id.nullable(),
    at: z.int().positive(),
    sql: z.string().trim().min(1).max(16000),
});
const ttl = 30 * 60_000;

// Private short-lived proof, never saved to workspace tabs, query history or chat.
// Authenticate the original AI output independently of the later user's execution.
export async function withSqlDraftProof(ctx: ActionContext, tabId: string | undefined, result: ActionResult): Promise<ActionResult> {
    if (!memoryFeatures.sql || !tabId || result.failed || result.needsClarification || result.fixedSql.trim() === ctx.sql.trim()) return result;
    const parsed = proof.safeParse({
        kind: 'copilot-sql-v1',
        userId: ctx.userId,
        organizationId: ctx.organizationId,
        connectionId: ctx.connectionId,
        database: ctx.database ?? null,
        schema: ctx.activeSchema ?? null,
        tabId,
        sql: result.fixedSql,
        at: Date.now(),
    });
    if (!parsed.success) return result;
    const token = await encrypt(JSON.stringify(parsed.data)).catch(() => null);
    return token ? { ...result, sqlDraftProof: token } : result;
}

export async function readSqlDraftProof(token: string, owner: { organizationId: string; userId: string; connectionId: string }, execution: MemoryHistoryRow) {
    if (!execution.tabId || token.length > 100000 || token.split(':').length !== 3) return null;
    try {
        const draft = proof.parse(JSON.parse(await decrypt(token)));
        if (
            draft.userId !== owner.userId ||
            draft.organizationId !== owner.organizationId ||
            draft.connectionId !== owner.connectionId ||
            draft.database !== execution.database ||
            draft.tabId !== execution.tabId ||
            draft.at > execution.createdAt.getTime() ||
            Date.now() - draft.at > ttl
        )
            return null;
        return { sql: draft.sql, schema: draft.schema };
    } catch {
        return null;
    }
}
