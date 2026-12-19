'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { parseAsString, parseAsStringLiteral, useQueryState } from 'nuqs';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { DeveloperGuide } from '@/components/app-development/guide';
import { DevelopmentProjects } from '@/components/app-development/projects';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { catalogListings, type AppListing } from '@/lib/apps/catalog';
import { useAppsClient, useAppsEnabled } from '@/lib/apps/transport';
import { appsKey, useAppError, useApps, useInstallFailures } from '@/lib/apps/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { CATALOG_TTL, type CatalogSnapshot, type AppAction } from '@getdory/app-protocol';
import { DataDirectories } from './directories';
import { AppCard } from './app-card';
import { LocalInstall } from './local-install';

type Filter = 'all' | 'installed' | 'remote' | 'directories' | 'development';
type Selection = { selected: string | null; select: (id: string | null) => void; onPick?: (appId: string) => void };
type Request = { id: string; action: AppAction; nativeApproved?: boolean };

export function AppCenter() {
    const [filter, setFilter] = useQueryState('tab', parseAsStringLiteral(['all', 'installed', 'remote', 'directories', 'development'] as const).withDefault('all'));
    const [selected, setSelected] = useQueryState('app', parseAsString);
    return <Catalog filter={filter} setFilter={setFilter} selected={selected} select={id => void setSelected(id, { history: id ? 'push' : 'replace' })} />;
}

export function AppPicker(props: Selection) {
    const [filter, setFilter] = useState<Filter>('all');
    return <Catalog filter={filter} setFilter={setFilter} {...props} />;
}

function Catalog({ filter, setFilter, onPick, selected, select }: Selection & { filter: Filter; setFilter: (filter: Filter) => void }) {
    const t = useTranslations('AppCenter');
    const errorLabel = useAppError();
    const access = useCurrentOrganizationAccess();
    const bridge = useAppsClient();
    const apps = useApps();
    const failures = useInstallFailures(access.data?.userId);
    const client = useQueryClient();
    const scope = [access.data?.organizationId, access.data?.userId];
    const devLabels = useTranslations('AppDevelopment');
    const devTab = useAppsEnabled() && !onPick;
    const development = devTab && filter === 'development' && !selected;
    const adminTab = Boolean(!onPick && apps.data?.capabilities?.canManageDirectories);
    const directories = (filter === 'directories' || filter === 'remote') && adminTab && !selected;
    const [pickAfterInstall, setPickAfterInstall] = useState<string>();
    useEffect(() => {
        if (
            pickAfterInstall &&
            apps.data?.installed.some(app => app.enabled && app.manifest.type === 'datasource' && app.manifest.id === pickAfterInstall) &&
            !apps.data.jobs?.some(job => job.appId === pickAfterInstall)
        ) {
            onPick?.(pickAfterInstall);
            setPickAfterInstall(undefined);
        }
    }, [pickAfterInstall, apps.data, onPick]);
    const catalogKey = ['app-catalog', ...scope];
    const mediaKey = (revision?: number) => ['app-media', ...scope, revision];
    const cacheOptions = { gcTime: 60 * 60_000, retry: false, networkMode: 'always' as const };
    const enabled = apps.isSuccess && access.isSuccess && !directories && !development;
    async function loadCatalog(force: boolean) {
        if (!force && !client.getQueryData(catalogKey)) {
            const cached = await bridge!.catalogSnapshot('cached');
            if (cached) {
                if (cached.ageMs < CATALOG_TTL) return cached;
                // Display the verified disk copy while the same query revalidates.
                client.setQueryData(catalogKey, cached);
            }
        }
        const result = await bridge!.catalogSnapshot(force ? 'refresh' : 'auto');
        if (!result) throw new Error('CATALOG_UNAVAILABLE');
        return result;
    }
    const catalog = useQuery<CatalogSnapshot>({
        ...cacheOptions,
        queryKey: catalogKey,
        queryFn: () => loadCatalog(false),
        enabled,
        staleTime: query => Math.max(0, CATALOG_TTL - (query.state.data?.ageMs ?? 0)),
        refetchInterval: query =>
            query.state.data && !query.state.error ? Math.max(1000, CATALOG_TTL - query.state.data.ageMs - (Date.now() - query.state.dataUpdatedAt)) : false,
    });
    const revision = catalog.data?.revision;
    const media = useQuery({
        ...cacheOptions,
        queryKey: mediaKey(revision),
        queryFn: () => bridge!.catalogMedia(revision),
        enabled: enabled && Boolean(catalog.data?.entries.length),
        staleTime: query => (query.state.data?.length ? Infinity : CATALOG_TTL),
    });

    // Keep the mutation observer above the grid/detail switch, including in the connection picker.
    const mutationKey = ['app-action', ...scope];
    const management = useMutation({
        mutationKey,
        mutationFn: ({ action, id, nativeApproved }: Request) => bridge!.manage(action, id, nativeApproved),
        networkMode: 'always',
        onSuccess: () => client.invalidateQueries({ queryKey: appsKey }),
    });
    const requests = useMutationState({
        filters: { mutationKey },
        select: ({ state }) => ({ request: state.variables as Request, pending: state.status === 'pending', error: state.error }),
    });
    const latest = new Map(requests.map(state => [state.request.id, state]));
    const embedded = Boolean(onPick);
    const listScroll = useRef(0);
    const viewport = useRef<HTMLDivElement>(null);
    const lastCard = useRef<string | null>(null);
    useLayoutEffect(() => {
        const node = viewport.current;
        if (!node) return;
        node.scrollTop = selected ? 0 : listScroll.current;
        if (selected && !embedded) node.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
        else if (!selected && lastCard.current) node.querySelector<HTMLElement>(`[data-app-id="${CSS.escape(lastCard.current)}"]`)?.focus({ preventScroll: true });
        lastCard.current = selected;
    }, [selected, embedded]);

    const snapshot = apps.data;
    const listings = snapshot ? catalogListings(snapshot, catalog.data?.entries ?? [], !selected && filter === 'installed', media.data) : [];
    const items = embedded ? listings.filter(item => (item.installed?.manifest ?? item.release)?.type === 'datasource') : listings;
    const detail = items.find(item => item.id === selected);
    const refreshing = apps.isLoading || catalog.isFetching || media.isFetching;
    const failure = development ? null : (apps.error ?? (directories ? null : catalog.error));
    const retry = () => {
        void apps.refetch();
        if (!apps.isSuccess || !enabled) return;
        void client
            .fetchQuery({ ...cacheOptions, queryKey: catalogKey, staleTime: 0, queryFn: () => loadCatalog(true) })
            .then(next => client.fetchQuery({ ...cacheOptions, queryKey: mediaKey(next.revision), staleTime: 0, queryFn: () => bridge!.catalogMedia(next.revision, true) }))
            .catch(() => {}); // Query errors are rendered below.
    };

    if (access.isPending || apps.isLoading) return <DelayedLoader className="my-12" />;
    if (!access.isSuccess || (!access.data.permissions.workspace.read && !snapshot?.capabilities?.canManageApps) || !bridge) return <p role="alert">{t('unavailable')}</p>;

    function renderApp(item: AppListing) {
        if (!snapshot) return null;
        const request = latest.get(item.id);
        return (
            <AppCard
                key={JSON.stringify([...scope, item.id])}
                item={item}
                apps={snapshot}
                onPick={onPick}
                showDetails={selected ? undefined : () => select(item.id)}
                pending={request?.pending ? request.request.action : undefined}
                error={request?.error ?? snapshot.failures?.[item.id] ?? failures?.[item.id]}
                run={(action, nativeApproved) =>
                    management.mutate(
                        { id: item.id, action, nativeApproved },
                        {
                            onSuccess: () => {
                                if (
                                    onPick &&
                                    action === 'install' &&
                                    item.release?.type === 'datasource' &&
                                    access.data?.permissions.connection.create &&
                                    access.data.permissions.data.read &&
                                    snapshot.capabilities?.canBindDirectory !== false
                                )
                                    setPickAfterInstall(item.id);
                            },
                        },
                    )
                }
            />
        );
    }

    return (
        <div
            ref={viewport}
            className={onPick ? 'h-[62vh] min-h-0 overflow-y-auto p-5 md:h-[70vh]' : 'min-h-0 flex-1 overflow-y-auto'}
            onScroll={event => {
                if (!selected) listScroll.current = event.currentTarget.scrollTop;
            }}
        >
            <section className={onPick ? 'space-y-5' : 'mx-auto w-full max-w-[1440px] space-y-6 px-5 py-8 md:px-8'}>
                {selected ? (
                    !onPick && (
                        <Button data-testid="app-back" type="button" variant="ghost" size="sm" className="-ml-2" onClick={() => select(null)}>
                            <ArrowLeft />
                            {t('title')}
                        </Button>
                    )
                ) : (
                    <>
                        {!onPick && (
                            <header className="space-y-1.5">
                                <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
                                <p className="text-sm text-muted-foreground">{t(snapshot?.capabilities?.runtime === 'server' ? 'serverSubtitle' : 'subtitle')}</p>
                            </header>
                        )}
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
                                    {!onPick && snapshot?.capabilities?.canManageApps && <LocalInstall key={JSON.stringify(scope)} apps={snapshot} />}
                                    <Button type="button" variant="ghost" size="sm" disabled={refreshing} onClick={retry}>
                                        {refreshing ? <DelayedLoader variant="inline" /> : <RotateCw />}
                                        {failure ? t('retry') : t('refresh')}
                                    </Button>
                                </div>
                            )}
                        </div>
                    </>
                )}
                {failure && (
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
