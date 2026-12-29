'use client';

import { useParams } from 'next/navigation';
import { IconFileAi, IconUsers } from '@tabler/icons-react';
import { IconBrandGithub } from '@tabler/icons-react';
import React from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenuButton } from '@/registry/new-york-v4/ui/sidebar';
import { useAppsEnabled, useServerApps } from '@/lib/apps/transport';
import { isPluginConnection, localizedViewTitle } from '@getdory/app-protocol';
import { canUseConnectionApp, connectionAppPath } from '@/lib/apps/navigation';
import { useAppCatalogResources } from '@/components/app-center/use-app-catalog';
import { useAppEvents, useApps } from '@/lib/apps/client';
import { menuTarget, sidebarNavigation } from '@/lib/apps/workspace';
import { useDevelopment } from '@/components/app-development/host';
import { usePluginSession } from '@/components/app-workspace/session';
import { parseAsString, useQueryStates } from 'nuqs';
import { pageCapability } from '@/lib/organization/feature-navigation';
import { hasCapability } from '@dory/shared/types/organization';
import { useCurrentOrganizationAccess } from '../organization-context';
import { NavMain } from './nav-main';
import { NavUser } from './nav-user';
import {
    Layers,
    PanelsTopLeft,
    Archive,
    ArrowDownToLine,
    ArrowUpCircle,
    Bot,
    BrainCircuit,
    Compass,
    Database,
    FileChartColumn,
    History,
    Wrench,
    FileChartColumnIncreasing,
    GitCompareArrows,
    ArrowRightLeft,
    SquareCode,
    Search,
    Star,
    X,
} from 'lucide-react';
import { NavSecondary } from './nav-secondary';
import { ConnectionSwitcher } from './connection-switcher';
import { Separator } from '@/registry/new-york-v4/ui/separator';
import { DoryLogo } from '@/components/@dory/ui/logo';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { User } from 'better-auth';
import { useAtomValue } from 'jotai';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { buildExplorerBasePath, buildExplorerDatabasePath } from '@/lib/explorer/build-path';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { cn } from '@dory/web-utils';
import type { ConnectionListItem } from '@dory/shared/types/connections';
import { driverSupportsDataImport } from '@/lib/client/import-capabilities';

type AppSidebarProps = React.ComponentProps<typeof Sidebar> & {
    initialUser?: User | null;
    organizationId: string;
    enterpriseLicense: boolean;
};

const GITHUB_REPO_URL = 'https://github.com/dorylab/dory';
const SIDEBAR_STAR_NOTIFICATION_KEY = 'dory:sidebar:star-notification:v1';

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
    return {};
}

function getExplorerDefaultDatabase(connection?: ConnectionListItem['connection'] | null) {
    if (!connection) return null;

    const database = connection.database?.trim();
    if (connection.type !== 'duckdb') {
        return database || null;
    }

    const options = parseConnectionOptions(connection.options);
    if (options.mode === 'motherduck') {
        return database || null;
    }

    return null;
}

function PluginNavMain({ organization, devId }: { organization: string; devId?: string }) {
    const installed = usePluginSession();
    const development = useDevelopment();
    const session = devId ? development?.session && sidebarNavigation(development.session) : installed.navigation;
    const [{ database, table }] = useQueryStates({ database: parseAsString, table: parseAsString });
    const t = useTranslations('AppSidebar');
    const locale = useLocale();
    if (!session || session.manifest.workspace.mode === 'full') return null;

    const { workspace } = session.manifest;
    const items = session.views.map(view => {
        const sql = 'builtin' in view && view.builtin === 'dory.sql-console';
        const scopedDatabase = session.databases ? (database ?? undefined) : undefined;
        const { url, pathname } = menuTarget(organization, session, view, table ?? undefined, devId, undefined, scopedDatabase);
        return {
            title: 'path' in view ? localizedViewTitle(view, devId && development ? development.locale : locale) : sql ? t('SQLConsole') : t('Explorer'),
            icon: sql ? SquareCode : 'builtin' in view ? Compass : view.id === workspace.defaultView ? Layers : PanelsTopLeft,
            url,
            matchPrefix: pathname,
            requiresConnection: true,
        };
    });
    return <NavMain items={items} hasActiveConnection />;
}

export function AppSidebar({ initialUser = null, organizationId, enterpriseLicense, ...props }: AppSidebarProps) {
    const params = useParams<{ organization: string; connectionId?: string; devId?: string; standaloneAppId?: string }>();
    const resolvedUser = initialUser ?? null;
    const t = useTranslations('AppSidebar');
    const locale = useLocale();
    useAppEvents();
    const organization = params.organization;
    const connectionId = params.connectionId;
    const currentConnection = useAtomValue(currentConnectionAtom);
    const currentConnectionRecord = currentConnection?.connection;
    const currentRouteConnection = currentConnectionRecord && currentConnectionRecord.id === connectionId ? currentConnectionRecord : null;
    const defaultDatabase = currentRouteConnection ? getExplorerDefaultDatabase(currentRouteConnection) : null;
    const currentConnectionType = currentRouteConnection?.type ?? null;
    const supportsOperationalPages = currentConnectionType === 'clickhouse';
    const supportsImport = driverSupportsDataImport(currentConnectionType);
    const explorerUrl =
        connectionId && defaultDatabase
            ? buildExplorerDatabasePath({ organization, connectionId }, defaultDatabase)
            : connectionId
              ? buildExplorerBasePath({ organization, connectionId })
              : `/${organization}/connections`;
    const dataSourcesUrl = `/${organization}/connections`;
    const sqlConsoleUrl = connectionId ? `/${organization}/${connectionId}/sql-console` : `/${organization}/connections`;
    const chatbotUrl = connectionId ? `/${organization}/${connectionId}/chatbot` : `/${organization}/chatbot`;
    const [updaterState, setUpdaterState] = React.useState<{ readyToInstall: boolean; version: string | null }>({
        readyToInstall: false,
        version: null,
    });
    const [isRestartingUpdate, setIsRestartingUpdate] = React.useState(false);
    const restartInFlightRef = React.useRef(false);
    const updateTooltip = updaterState.version ? t('UpdateTooltip', { version: updaterState.version }) : t('UpdateTooltipUnknown');
    const [showStarNotification, setShowStarNotification] = React.useState<boolean | null>(null);

    const access = useCurrentOrganizationAccess();
    const permissions = access.isSuccess ? access.data.permissions : undefined;
    const visible = (item: { url: string }) => {
        const required = pageCapability(item.url, connectionId);
        return !required || Boolean(permissions && hasCapability(permissions, required));
    };
    const appCenterUrl = `/${organization}/apps`;
    const server = useServerApps();
    const showAppCenter = useAppsEnabled() && (server?.platformAdmin || permissions?.workspace.read);
    const organizationItems = [
        { title: t('DataSources'), url: dataSourcesUrl, icon: Database, requiresConnection: false },
        { title: t('Chatbot'), url: `/${organization}/work`, icon: Bot, requiresConnection: false },
        { title: t('Reports'), url: `/${organization}/reports`, icon: FileChartColumn, requiresConnection: false },
        { title: t('Knowledge'), url: `/${organization}/knowledge`, matchPrefix: `/${organization}/knowledge`, icon: BrainCircuit, requiresConnection: false },
    ];
    const apps = useApps();
    useAppCatalogResources(apps, Boolean(showAppCenter && !server));
    const scope = access.isSuccess ? access.data : undefined;
    const extensions =
        connectionId && showAppCenter && scope && permissions?.workspace.read && permissions.connection.read && permissions.data.read && currentRouteConnection
            ? (apps.data?.installed.flatMap(({ manifest, enabled }) => {
                  if (!enabled || manifest.type !== 'connection' || !canUseConnectionApp(manifest, currentRouteConnection, scope)) return [];
                  return manifest.workspace.views.map(view => {
                      const url = connectionAppPath(organization, connectionId, manifest, view.id);
                      return { title: localizedViewTitle(view, locale), icon: view.icon === 'search' ? Search : PanelsTopLeft, url, matchPrefix: url, requiresConnection: true };
                  });
              }) ?? [])
            : [];
    const nativeItems = connectionId
        ? [
              {
                  title: t('SQLConsole'),
                  url: sqlConsoleUrl,
                  icon: SquareCode,
                  requiresConnection: true,
                  instantNavigation: true,
              },
              {
                  title: t('Explorer'),
                  url: explorerUrl,
                  matchPrefix: buildExplorerBasePath({ organization, connectionId }),
                  icon: Compass,
                  requiresConnection: true,
                  instantNavigation: true,
              },
              {
                  title: t('Chatbot'),
                  url: chatbotUrl,
                  icon: IconFileAi,
                  requiresConnection: true,
              },
              ...(supportsImport
                  ? [
                        {
                            title: t('Import'),
                            url: `/${organization}/${connectionId}/import`,
                            matchPrefix: `/${organization}/${connectionId}/import`,
                            icon: ArrowDownToLine,
                            requiresConnection: true,
                        },
                    ]
                  : []),
              ...extensions,
              ...(supportsOperationalPages
                  ? [
                        {
                            title: t('Monitoring'),
                            url: `/${organization}/${connectionId}/monitoring/overview`,
                            matchPrefix: `/${organization}/${connectionId}/monitoring`,
                            icon: FileChartColumnIncreasing,
                            requiresConnection: true,
                            instantNavigation: true,
                        },
                        {
                            title: t('Privileges'),
                            url: `/${organization}/${connectionId}/privileges`,
                            icon: IconUsers,
                            requiresConnection: true,
                        },
                    ]
                  : []),
          ]
        : organizationItems;
    const moreItems = [
        { title: t('AgentRuns'), url: `/${organization}/agent-runs`, icon: History, requiresConnection: false },
        {
            title: t('Artifacts'),
            url: `/${organization}/artifacts`,
            icon: Archive,
            requiresConnection: false,
        },
    ];
    const visibleMoreItems = connectionId ? [] : moreItems.filter(visible);
    const toolGroups = connectionId
        ? []
        : [
              {
                  title: t('DataTools'),
                  icon: Wrench,
                  items: [
                      {
                          title: t('Migration'),
                          url: `/${organization}/migrations`,
                          icon: ArrowRightLeft,
                          requiresConnection: false,
                      },
                      {
                          title: t('SchemaCompare'),
                          url: `/${organization}/comparisons`,
                          icon: GitCompareArrows,
                          requiresConnection: false,
                      },
                      {
                          title: t('DataCompare'),
                          url: `/${organization}/data-compare`,
                          icon: GitCompareArrows,
                          requiresConnection: false,
                      },
                      {
                          title: t('InstanceDiagnostics'),
                          url: `/${organization}/instance-diagnostics`,
                          icon: FileChartColumnIncreasing,
                          requiresConnection: false,
                      },
                  ].filter(visible),
              },
          ].filter(group => group.items.length > 0);

    React.useEffect(() => {
        if (!window.updateBridge) return;
        let disposed = false;

        window.updateBridge
            .getState()
            .then(state => {
                if (disposed) return;
                setUpdaterState(state);
            })
            .catch(() => undefined);

        const unsubscribe = window.updateBridge.onStateChanged(state => {
            if (disposed) return;
            setUpdaterState(state);
        });

        return () => {
            disposed = true;
            unsubscribe?.();
        };
    }, []);

    React.useEffect(() => {
        try {
            setShowStarNotification(window.localStorage.getItem(SIDEBAR_STAR_NOTIFICATION_KEY) !== 'dismissed');
        } catch {
            setShowStarNotification(true);
        }
    }, []);

    const handleRestartAndInstall = async () => {
        if (!window.updateBridge || restartInFlightRef.current) return;
        restartInFlightRef.current = true;
        setIsRestartingUpdate(true);
        try {
            const accepted = await window.updateBridge.restartAndInstall();
            if (!accepted) {
                restartInFlightRef.current = false;
                setIsRestartingUpdate(false);
            }
        } catch {
            restartInFlightRef.current = false;
            setIsRestartingUpdate(false);
        }
    };

    const dismissStarNotification = React.useCallback(() => {
        try {
            window.localStorage.setItem(SIDEBAR_STAR_NOTIFICATION_KEY, 'dismissed');
        } catch {
            // Ignore storage errors and only update local UI state.
        }
        setShowStarNotification(false);
    }, []);

    return (
        <Sidebar {...props}>
            <SidebarHeader className="pb-2">
                <ConnectionSwitcher user={resolvedUser} />
            </SidebarHeader>

            <SidebarContent>
                {params.devId ? (
                    <PluginNavMain organization={organization} devId={params.devId} />
                ) : params.standaloneAppId || isPluginConnection(connectionId) ? (
                    <PluginNavMain organization={organization} />
                ) : (
                    <NavMain
                        items={nativeItems.filter(visible)}
                        groups={toolGroups}
                        moreItems={visibleMoreItems}
                        moreTitle={t('More')}
                        disabled={!connectionId}
                        hasActiveConnection={!!connectionId}
                    />
                )}
                <div className="mt-auto space-y-2">
                    {showStarNotification ? (
                        <div className="px-2 group-data-[collapsible=icon]:hidden">
                            <div className="relative rounded-2xl border border-sidebar-border/80 bg-sidebar-accent/40 p-2.5 text-sm text-sidebar-foreground shadow-sm">
                                <div className="space-y-1.5 pr-6">
                                    <div className="flex min-w-0 items-center gap-1">
                                        <div className="inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
                                            <Star className="h-3 w-3 fill-current" />
                                        </div>
                                        <p className="truncate whitespace-nowrap text-[12px] font-medium leading-none tracking-[-0.02em]">{t('StarNotificationTitle')}</p>
                                    </div>
                                    <p className="text-xs leading-4.5 text-muted-foreground">{t('StarNotificationDescription')}</p>
                                </div>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className={cn('absolute right-2 top-2 h-5 w-5 shrink-0 rounded-full text-muted-foreground hover:text-foreground')}
                                    onClick={dismissStarNotification}
                                    aria-label={t('DismissStarNotification')}
                                >
                                    <X className="h-3 w-3" />
                                </Button>
                                <a
                                    href={GITHUB_REPO_URL}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={cn(buttonVariants({ size: 'sm' }), 'mt-2.5 w-full justify-center rounded-xl px-3 text-[13px]', 'min-w-0 gap-1.5')}
                                >
                                    <IconBrandGithub size={14} />
                                    <span className="truncate whitespace-nowrap">{t('StarNotificationAction')}</span>
                                </a>
                            </div>
                        </div>
                    ) : null}
                    <NavSecondary appCenterUrl={showAppCenter ? appCenterUrl : undefined} />
                </div>
            </SidebarContent>

            <div className="relative min-h-10 px-5 pb-3 pt-2 group-data-[collapsible=icon]:px-0">
                <div className="flex items-center gap-6 transition-[opacity,transform] duration-0 ease-out group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:translate-y-1 group-data-[collapsible=icon]:opacity-0">
                    <a
                        href={GITHUB_REPO_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 text-muted-foreground transition-colors hover:text-foreground"
                        aria-label="Dory"
                    >
                        <DoryLogo className="h-5 w-auto" />
                    </a>
                    {updaterState.readyToInstall ? (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Badge
                                        render={
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (isRestartingUpdate) return;
                                                    void handleRestartAndInstall();
                                                }}
                                                aria-disabled={isRestartingUpdate}
                                                className={isRestartingUpdate ? 'pointer-events-none opacity-60' : 'cursor-pointer'}
                                            />
                                        }
                                    />
                                }
                            >
                                {isRestartingUpdate ? t('Updating') : t('Update')}
                            </TooltipTrigger>
                            <TooltipContent side="right">{updateTooltip}</TooltipContent>
                        </Tooltip>
                    ) : null}
                </div>
                {updaterState.readyToInstall ? (
                    <div className="pointer-events-none absolute inset-x-0 top-2 flex translate-y-0.5 justify-center opacity-0 transition-[opacity,transform] duration-150 ease-out group-data-[collapsible=icon]:pointer-events-auto group-data-[collapsible=icon]:translate-y-0 group-data-[collapsible=icon]:opacity-100">
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <SidebarMenuButton
                                        type="button"
                                        aria-disabled={isRestartingUpdate}
                                        aria-label={isRestartingUpdate ? t('Updating') : t('Update')}
                                        onClick={() => {
                                            if (isRestartingUpdate) return;
                                            void handleRestartAndInstall();
                                        }}
                                        className={isRestartingUpdate ? 'pointer-events-none opacity-60' : undefined}
                                    />
                                }
                            >
                                <ArrowUpCircle className="h-4 w-4 shrink-0" />
                                <span>{isRestartingUpdate ? t('Updating') : t('Update')}</span>
                            </TooltipTrigger>
                            <TooltipContent side="right" align="center">
                                {updateTooltip}
                            </TooltipContent>
                        </Tooltip>
                    </div>
                ) : null}
            </div>

            <Separator />

            <SidebarFooter>
                <NavUser user={resolvedUser} organizationId={organizationId} enterpriseLicense={enterpriseLicense} />
            </SidebarFooter>
        </Sidebar>
    );
}
