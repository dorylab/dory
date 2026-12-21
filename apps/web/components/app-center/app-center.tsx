'use client';

import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { parseAsString, parseAsStringLiteral, useQueryState } from 'nuqs';

import { DeveloperGuide } from '@/components/app-development/guide';
import { DevelopmentProjects } from '@/components/app-development/projects';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import type { AppListing } from '@/lib/apps/catalog';
import { useAppsEnabled } from '@/lib/apps/transport';
import { useAppError, useApps } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { useAppCatalog } from './use-app-catalog';
import { DataDirectories } from './directories';
import { AppCard } from './app-card';
import { LocalInstall } from './local-install';

export function AppCenter() {
    const [filter, setFilter] = useQueryState('tab', parseAsStringLiteral(['all', 'installed', 'remote', 'directories', 'development'] as const).withDefault('all'));
    const [selected, setSelected] = useQueryState('app', parseAsString);
    const select = (id: string | null) => void setSelected(id, { history: id ? 'push' : 'replace' });
    const t = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const apps = useApps();
    const devLabels = useTranslations('AppDevelopment');
    const devTab = useAppsEnabled();
    const development = devTab && filter === 'development' && !selected;
    const adminTab = Boolean(apps.data?.capabilities?.canManageDirectories);
    const directories = (filter === 'directories' || filter === 'remote') && adminTab && !selected;
    const { access, bridge, scope, listings: items, actions, refreshing, failure, retry } = useAppCatalog(apps, !directories && !development, !selected && filter === 'installed');
    const listScroll = useRef(0);
    const viewport = useRef<HTMLDivElement>(null);
    const lastCard = useRef<string | null>(null);
    useLayoutEffect(() => {
        const node = viewport.current;
        if (!node) return;
        node.scrollTop = selected ? 0 : listScroll.current;
        if (selected) node.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
        else if (!selected && lastCard.current) node.querySelector<HTMLElement>(`[data-app-id="${CSS.escape(lastCard.current)}"]`)?.focus({ preventScroll: true });
        lastCard.current = selected;
    }, [selected]);

    const snapshot = apps.data;
    const detail = items.find(item => item.id === selected);
    if (access.isPending || apps.isLoading) return <DelayedLoader className="my-12" />;
    if (!access.isSuccess || (!access.data.permissions.workspace.read && !snapshot?.capabilities?.canManageApps) || !bridge) return <p role="alert">{t('unavailable')}</p>;

    function renderApp(item: AppListing) {
        if (!snapshot) return null;
        return <AppCard key={JSON.stringify([...scope, item.id])} item={item} apps={snapshot} showDetails={selected ? undefined : () => select(item.id)} {...actions(item.id)} />;
    }

    return (
        <div
            ref={viewport}
            className="min-h-0 flex-1 overflow-y-auto"
            onScroll={event => {
                if (!selected) listScroll.current = event.currentTarget.scrollTop;
            }}
        >
            <section className="mx-auto w-full max-w-[1440px] space-y-6 px-5 py-8 md:px-8">
                {selected ? (
                    <Button data-testid="app-back" type="button" variant="ghost" size="sm" className="-ml-2" onClick={() => select(null)}>
                        <ArrowLeft />
                        {t('title')}
                    </Button>
                ) : (
                    <>
                        <header className="space-y-1.5">
                            <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
                            <p className="text-sm text-muted-foreground">{t(snapshot?.capabilities?.runtime === 'server' ? 'serverSubtitle' : 'subtitle')}</p>
                        </header>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <Tabs
                                value={((filter === 'directories' || filter === 'remote') && !adminTab) || (filter === 'development' && !devTab) ? 'all' : filter}
                                onValueChange={value =>
                                    setFilter(value === 'development' || value === 'remote' || value === 'directories' || value === 'installed' ? value : 'all')
                                }
                            >
                                <TabsList>
                                    <TabsTrigger value="all">{t('all')}</TabsTrigger>
                                    <TabsTrigger value="installed">{t('installed')}</TabsTrigger>
                                    {devTab && <TabsTrigger value="development">{devLabels('development')}</TabsTrigger>}
                                    {adminTab && <TabsTrigger value="remote">{t('remoteSources')}</TabsTrigger>}
                                    {adminTab && <TabsTrigger value="directories">{t('directories')}</TabsTrigger>}
                                </TabsList>
                            </Tabs>
                            {!development && !directories && (
                                <div className="flex flex-wrap items-center gap-2">
                                    {snapshot?.capabilities?.canManageApps && <LocalInstall key={JSON.stringify(scope)} apps={snapshot} />}
                                    <Button type="button" variant="ghost" size="sm" disabled={refreshing} onClick={retry}>
                                        {refreshing ? <DelayedLoader variant="inline" /> : <RotateCw />}
                                        {failure ? t('retry') : t('refresh')}
                                    </Button>
                                </div>
                            )}
                        </div>
                    </>
                )}
                {!development && failure && (
                    <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/50 p-3 text-sm" role="alert">
                        {errorLabel(failure)}
                        {selected && (
                            <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
                                {t('retry')}
                            </Button>
                        )}
                    </div>
                )}
                {development ? (
                    <>
                        <DeveloperGuide />
                        <DevelopmentProjects />
                    </>
                ) : directories && snapshot && access.data ? (
                    <DataDirectories key={filter} remote={filter === 'remote'} installed={snapshot.installed} userId={access.data.userId} />
                ) : selected && detail ? (
                    renderApp(detail)
                ) : !selected && items.length > 0 ? (
                    <div data-testid="app-grid" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4">
                        {items.map(renderApp)}
                    </div>
                ) : refreshing ? (
                    <DelayedLoader className="my-12" />
                ) : (
                    !failure && (
                        <p className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                            {t(selected ? 'notFound' : filter === 'installed' ? 'emptyInstalled' : 'emptyCatalog')}
                        </p>
                    )
                )}
            </section>
        </div>
    );
}
