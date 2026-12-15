'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { parseAsStringLiteral, useQueryState } from 'nuqs';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { catalogListings } from '@/lib/apps/catalog';
import { appsBridge, useAppError, useApps } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { AppCard } from './app-card';

type Filter = 'all' | 'installed';

export function AppCenter() {
    const t = useTranslations('AppCenter');
    const [filter, setFilter] = useQueryState('tab', parseAsStringLiteral(['all', 'installed'] as const).withDefault('all'));
    return (
        <section className="mx-auto w-full max-w-5xl px-6 py-8 md:px-12">
            <h1 className="mb-2 text-2xl font-bold">{t('title')}</h1>
            <p className="mb-6 text-sm text-muted-foreground">{t('subtitle')}</p>
            <Catalog filter={filter} setFilter={setFilter} />
        </section>
    );
}

export function AppPicker({ onPick }: { onPick: (appId: string) => void }) {
    const [filter, setFilter] = useState<Filter>('all');
    return <Catalog filter={filter} setFilter={setFilter} onPick={onPick} />;
}

function Catalog({ filter, setFilter, onPick }: { filter: Filter; setFilter: (filter: Filter) => void; onPick?: (appId: string) => void }) {
    const t = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const access = useCurrentOrganizationAccess();
    const apps = useApps();
    const catalog = useQuery({
        queryKey: ['desktop-app-catalog', access.data?.organizationId, access.data?.userId],
        queryFn: () => appsBridge().catalog(),
        enabled: apps.isSuccess && access.isSuccess,
        staleTime: 60_000,
        retry: false,
        networkMode: 'always',
    });
    const items = apps.data ? catalogListings(apps.data, catalog.data ?? [], filter === 'installed') : [];
    const refreshing = apps.isFetching || catalog.isFetching;
    const failure = apps.error ?? catalog.error;
    const retry = () => {
        void apps.refetch();
        if (apps.isSuccess) void catalog.refetch();
    };

    if (access.isPending || apps.isLoading) return <DelayedLoader className="my-12" />;
    if (!access.data?.permissions.workspace.read || typeof window === 'undefined' || !window.doryApps) return <p role="alert">{t('unavailable')}</p>;

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
                <Tabs value={filter} onValueChange={value => setFilter(value === 'installed' ? 'installed' : 'all')}>
                    <TabsList>
                        <TabsTrigger value="all">{t('all')}</TabsTrigger>
                        <TabsTrigger value="installed">{t('installed')}</TabsTrigger>
                    </TabsList>
                </Tabs>
                <Button variant="ghost" size="sm" disabled={refreshing} onClick={retry}>
                    {refreshing ? <DelayedLoader variant="inline" /> : <RotateCw />}
                    {failure ? t('retry') : t('refresh')}
                </Button>
            </div>
            {failure && (
                <p className="rounded-lg border bg-muted/50 p-3 text-sm" role="alert">
                    {errorLabel(failure)}
                </p>
            )}
            {items.length === 0 &&
                (refreshing ? (
                    <DelayedLoader className="my-12" />
                ) : (
                    !failure && (
                        <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                            {t(filter === 'installed' ? 'emptyInstalled' : 'emptyCatalog')}
                        </p>
                    )
                ))}
            {apps.data && items.map(item => <AppCard key={item.id} item={item} apps={apps.data} onPick={onPick} />)}
        </div>
    );
}
