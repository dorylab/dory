import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { CATALOG_TTL, type CatalogSnapshot, type AppAction } from '@getdory/app-protocol';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { catalogListings } from '@/lib/apps/catalog';
import { useAppsClient } from '@/lib/apps/transport';
import { appsKey, type useApps, useInstallFailures } from '@/lib/apps/client';

type Request = { id: string; action: AppAction; nativeApproved?: boolean };

export function useAppCatalogResources(apps: ReturnType<typeof useApps>, active: boolean, poll = false) {
    const access = useCurrentOrganizationAccess();
    const bridge = useAppsClient();
    const client = useQueryClient();
    const scope = [access.data?.organizationId, access.data?.userId];
    const catalogKey = ['app-catalog', ...scope];
    const mediaKey = (revision?: number) => ['app-media', ...scope, revision];
    const cacheOptions = { gcTime: 60 * 60_000, retry: false, networkMode: 'always' as const };
    const enabled = active && Boolean(bridge) && apps.isSuccess && access.isSuccess;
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
            poll && query.state.data && !query.state.error ? Math.max(1000, CATALOG_TTL - query.state.data.ageMs - (Date.now() - query.state.dataUpdatedAt)) : false,
    });
    const revision = catalog.data?.revision;
    const media = useQuery({
        ...cacheOptions,
        queryKey: mediaKey(revision),
        queryFn: () => bridge!.catalogMedia(revision),
        enabled: enabled && Boolean(catalog.data?.entries.length),
        staleTime: query => (query.state.data?.length ? Infinity : CATALOG_TTL),
    });

    const refreshing = apps.isLoading || catalog.isFetching || media.isFetching;
    const failure = apps.error ?? (active ? catalog.error : null);
    const retry = () => {
        void apps.refetch();
        if (!apps.isSuccess || !enabled) return;
        void client
            .fetchQuery({ ...cacheOptions, queryKey: catalogKey, staleTime: 0, queryFn: () => loadCatalog(true) })
            .then(next => client.fetchQuery({ ...cacheOptions, queryKey: mediaKey(next.revision), staleTime: 0, queryFn: () => bridge!.catalogMedia(next.revision, true) }))
            .catch(() => {}); // Query errors are rendered below.
    };

    return { access, bridge, scope, catalog, media, refreshing, failure, retry };
}

export function useAppCatalog(apps: ReturnType<typeof useApps>, active: boolean, installedOnly = false) {
    const { access, bridge, scope, catalog, media, refreshing, failure, retry } = useAppCatalogResources(apps, active, true);
    const failures = useInstallFailures(access.data?.userId);
    const client = useQueryClient();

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
    const snapshot = apps.data;
    const listings = snapshot ? catalogListings(snapshot, catalog.data?.entries ?? [], installedOnly, media.data) : [];

    function actions(id: string) {
        const request = latest.get(id);
        return {
            pending: request?.pending ? request.request.action : undefined,
            error: request?.error ?? snapshot?.failures?.[id] ?? failures?.[id],
            run: (action: AppAction, nativeApproved?: boolean) => management.mutate({ id, action, nativeApproved }),
        };
    }

    return { access, bridge, scope, listings, actions, refreshing, mediaLoading: media.isLoading, failure, retry, manage: management.mutateAsync };
}
