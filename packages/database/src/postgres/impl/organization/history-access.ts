import { and, eq, sql, type Column } from 'drizzle-orm';
import { isDesktopRuntime } from '@dory/shared/runtime';

export function historyOwner(table: { userId: Column; organizationId: Column; sourceHistory: Column }, userId: string) {
    const owner = eq(table.userId, userId);
    if (isDesktopRuntime()) return owner;
    return and(owner, sql`dory_history_visible(${table.organizationId}, ${userId}, ${table.sourceHistory})`)!;
}
