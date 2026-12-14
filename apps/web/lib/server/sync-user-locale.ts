'use server';

import { getDBService } from '@dory/database';
import { isLocale } from '@dory/i18n/locale-storage';
import { cookies } from 'next/headers';

import { getSessionFromRequest } from '@/lib/auth/session';

export async function syncUserLocale() {
    const locale = (await cookies()).get('locale')?.value;
    if (!locale || !isLocale(locale)) return;
    const userId = (await getSessionFromRequest())?.user.id;
    if (userId) {
        const db = await getDBService();
        await db.userPreferences.setLocale(userId, locale);
    }
}
