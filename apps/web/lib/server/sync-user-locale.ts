'use server';

import { getDBService } from '@dory/database';
import { isLocale } from '@dory/i18n/locale-storage';
import { cookies } from 'next/headers';

import { readDesktopAuthSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { getSessionFromRequest } from '@/lib/auth/session';

export async function syncUserLocale() {
    const locale = (await cookies()).get('locale')?.value;
    if (!locale || !isLocale(locale)) return;
    const userId = readDesktopAuthSnapshot()?.user.id ?? (await getSessionFromRequest())?.user.id;
    if (userId) {
        const db = await getDBService();
        await db.userPreferences.setLocale(userId, locale);
    }
}
