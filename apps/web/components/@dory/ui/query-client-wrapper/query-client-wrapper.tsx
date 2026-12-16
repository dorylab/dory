'use client';

import { isDesktopRuntime } from '@dory/shared/runtime';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

export default function QueryClientWrapper({ children }: { children: React.ReactNode }) {
    const t = useTranslations('DoryUI');
    const translate = useRef(t);
    useEffect(() => {
        translate.current = t;
    }, [t]);

    // Mounted query observers stay bound to their first client across locale updates.
    const [queryClient] = useState(
        () =>
            new QueryClient({
                // Electron's loopback server remains reachable without an internet connection.
                defaultOptions: isDesktopRuntime() ? { queries: { networkMode: 'offlineFirst' }, mutations: { networkMode: 'offlineFirst' } } : undefined,
                queryCache: new QueryCache({
                    onError: (error, query) => {
                        if (query.meta?.silentError) return;
                        const message = error instanceof Error ? error.message : String(error);
                        toast(translate.current('QueryClient.Error', { message }));
                    },
                }),
            }),
    );

    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
