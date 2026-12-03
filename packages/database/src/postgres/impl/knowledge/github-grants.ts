import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import { knowledgeGitHubGrants as grants } from '../../schemas';
import type { QueryDatabase } from '../sql-console/save-queries';

export class GitHubGrantStore {
    constructor(private readonly db: QueryDatabase) {}

    async storePicker(input: Omit<typeof grants.$inferInsert, 'connectorId'>) {
        await this.db.insert(grants).values(input);
    }

    async clearExpiredPickers() {
        await this.db.delete(grants).where(and(isNull(grants.connectorId), lte(grants.pickerExpiresAt, new Date())));
    }

    async picker(id: string, modelId: string, userId: string, installationId: string) {
        const [row] = await this.db
            .select({ tokens: grants.tokensEncrypted })
            .from(grants)
            .where(
                and(
                    eq(grants.id, id),
                    eq(grants.knowledgeModelId, modelId),
                    eq(grants.userId, userId),
                    eq(grants.installationId, installationId),
                    isNull(grants.connectorId),
                    gt(grants.pickerExpiresAt, new Date()),
                ),
            );
        if (!row) throw new Error('GitHub authorization expired. Connect GitHub again.');
        return row.tokens;
    }

    // GitHub rotates refresh tokens. Serialize refreshes across concurrent edit and sync operations.
    async connectorAccess(connectorId: string, resolve: (encrypted: string) => Promise<{ token: string; replacement?: string }>) {
        return this.db.transaction(async tx => {
            const [row] = await tx.select().from(grants).where(eq(grants.connectorId, connectorId)).for('update');
            if (!row) return null;
            const { token, replacement } = await resolve(row.tokensEncrypted);
            if (replacement) await tx.update(grants).set({ tokensEncrypted: replacement }).where(eq(grants.id, row.id));
            return token;
        });
    }
}
