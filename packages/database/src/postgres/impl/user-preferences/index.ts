import { and, eq, sql } from 'drizzle-orm';

import { getClient } from '../../client';
import { user } from '../../schemas/auth-schema';

export const userPreferences = {
    async getLocale(userId: string) {
        const db = await getClient();
        const [row] = await db.select({ locale: user.locale }).from(user).where(eq(user.id, userId));
        return row?.locale ?? null;
    },

    async setLocale(userId: string, locale: string) {
        const db = await getClient();
        await db.update(user).set({ locale }).where(and(eq(user.id, userId), sql`${user.locale} is distinct from ${locale}`));
    },
};
