import type { PostgresDBClient } from '@dory/shared';
import { newEntityId } from '@dory/shared/id';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { userExtensions as extensions, type UserExtensionKind } from '../schemas/user-extensions';

export const USER_EXTENSION_LIMIT = 50;
const summary = { id: extensions.id, name: extensions.name, description: extensions.description, enabled: extensions.enabled };
const fields = { ...summary, value: extensions.value };

function owner(userId: string, kind: UserExtensionKind, id?: string) {
    return and(eq(extensions.userId, userId), eq(extensions.kind, kind), id === undefined ? undefined : eq(extensions.id, id));
}

export class PostgresUserExtensionsRepository {
    constructor(private readonly db: PostgresDBClient) {}

    list(userId: string, kind: UserExtensionKind) {
        return this.db.select(fields).from(extensions).where(owner(userId, kind)).orderBy(desc(extensions.createdAt), extensions.id).limit(USER_EXTENSION_LIMIT);
    }

    async get(userId: string, kind: UserExtensionKind, id: string) {
        const [item] = await this.db
            .select(fields)
            .from(extensions)
            .where(owner(userId, kind, id))
            .limit(1);
        return item ?? null;
    }

    async create(userId: string, kind: UserExtensionKind, input: { name: string; description: string; value: string }) {
        const { name, description, value } = input;
        if (!name.trim() || !value.trim() || [name, description, value].some(field => field.includes('\0'))) throw new Error('Invalid extension');
        if (kind === 'mcp') {
            const endpoint = new URL(value);
            if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || /[?#]/.test(value)) throw new Error('Invalid MCP endpoint');
        }
        return this.db.transaction(
            async tx => {
                await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['user-extensions', userId, kind])}, 0))`);
                const [used] = await tx.select({ total: count() }).from(extensions).where(owner(userId, kind));
                if (used.total >= USER_EXTENSION_LIMIT) return null;
                const [item] = await tx.insert(extensions).values({ id: newEntityId(), userId, kind, name, description, value }).returning(fields);
                return item ?? null;
            },
            { isolationLevel: 'read committed' },
        );
    }

    async setEnabled(userId: string, kind: UserExtensionKind, id: string, enabled: boolean) {
        const [item] = await this.db
            .update(extensions)
            .set({ enabled })
            .where(owner(userId, kind, id))
            .returning(summary);
        return item ?? null;
    }

    async remove(userId: string, kind: UserExtensionKind, id: string) {
        const [item] = await this.db
            .delete(extensions)
            .where(owner(userId, kind, id))
            .returning({ id: extensions.id });
        return Boolean(item);
    }
}
