'use client';

import { useMutation } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import { useEffect } from 'react';

import { syncUserLocale } from '@/lib/server/sync-user-locale';

export function UserLocaleSync({ userId }: { userId: string }) {
    const locale = useLocale();
    const { mutate } = useMutation({ mutationFn: () => syncUserLocale(), retry: 1, scope: { id: 'user-locale' } });
    useEffect(() => {
        mutate();
    }, [locale, userId, mutate]);
    return null;
}
