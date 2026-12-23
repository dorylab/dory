'use client';

import type { ConnectionListItem } from '@dory/shared/types/connections';
import { isPluginConnection, type PluginConnection } from '@getdory/app-protocol';
import { Database, ChevronsUpDown, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { ConnectionRow, SourceRow, SourceStatus, WorkspaceIcon } from './source-row';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/registry/new-york-v4/ui/sidebar';
import { DatabaseTypeIcon } from '../../../connections/components/database-type-icon';

type Props = {
    sources: ConnectionListItem[];
    pluginSources: PluginConnection[];
    pluginDriver: (source: PluginConnection) => { type: string; icon?: string };
    pluginStatus: ConnectionListItem['connection']['lastCheckStatus'];
    canOpenPlugin: boolean;
    onChoosePlugin: (connection: PluginConnection) => void;
    sourceId?: string;
    open: boolean;
    busy: boolean;
    loading: boolean;
    error: Error | null;
    canOpen: boolean;
    canCreate: boolean;
    onOpenChange: (open: boolean) => void;
    onWorkspace: () => void;
    onChoose: (source: ConnectionListItem, identityId?: string) => void;
    onCreate: () => void;
};

export function DesktopSourceDirectory({
    sources,
    pluginSources,
    pluginDriver,
    pluginStatus,
    canOpenPlugin,
    onChoosePlugin,
    sourceId,
    open,
    busy,
    loading,
    error,
    canOpen,
    canCreate,
    onOpenChange,
    onWorkspace,
    onChoose,
    onCreate,
}: Props) {
    const t = useTranslations('Connections');
    const workspace = useTranslations('AppSidebar')('WorkspaceTitle');
    const { isMobile } = useSidebar();
    const selected = sources.find(item => item.connection.id === sourceId)?.connection;
    const plugin = pluginSources.find(item => item.id === sourceId);
    const pluginRoute = isPluginConnection(sourceId);
    const title = pluginRoute ? (plugin?.name ?? t(pluginStatus === 'error' ? 'Disconnected' : 'Loading connections')) : selected?.name || workspace;
    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu open={open} onOpenChange={onOpenChange}>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton size="lg" title={title} className="gap-2 data-[state=open]:bg-sidebar-accent">
                            <span className="grid size-8 shrink-0 place-items-center">
                                {plugin ? (
                                    <DatabaseTypeIcon {...pluginDriver(plugin)} className="max-h-7 max-w-7" />
                                ) : pluginRoute ? (
                                    <Database className="size-5" />
                                ) : selected ? (
                                    <DatabaseTypeIcon type={selected.type} className="max-h-7 max-w-7" />
                                ) : (
                                    <WorkspaceIcon />
                                )}
                            </span>
                            {pluginRoute ? <SourceStatus status={pluginStatus} /> : selected && <SourceStatus status={selected.lastCheckStatus} />}
                            <span className="flex-1 truncate font-semibold">{title}</span>
                            <ChevronsUpDown className="ml-auto size-3 shrink-0 text-muted-foreground" />
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side={isMobile ? 'bottom' : 'right'} align="start" sideOffset={4} className="w-70 max-w-[calc(100vw-1rem)] rounded-lg">
                        <DropdownMenuItem
                            onSelect={onWorkspace}
                            aria-current={!sourceId ? 'page' : undefined}
                            className="gap-2 p-2 text-muted-foreground aria-[current=page]:bg-sidebar-accent"
                        >
                            <WorkspaceIcon />
                            {workspace}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        {pluginSources.map(source => (
                            <DropdownMenuItem
                                key={source.id}
                                disabled={busy || !canOpenPlugin}
                                onSelect={() => onChoosePlugin(source)}
                                aria-current={plugin === source ? 'page' : undefined}
                                className="min-h-16 gap-2 p-2 aria-[current=page]:bg-sidebar-accent"
                            >
                                <SourceRow
                                    {...pluginDriver(source)}
                                    name={source.name}
                                    detail={source.appName}
                                    status={plugin === source ? pluginStatus : 'unknown'}
                                    active={plugin === source}
                                />
                            </DropdownMenuItem>
                        ))}
                        {loading ? (
                            <DelayedLoader className="h-12" />
                        ) : error ? (
                            <p role="alert" className="p-2 text-sm">
                                {error.message}
                            </p>
                        ) : (
                            sources.map(source => {
                                const { connection } = source;
                                const identities = source.identities.filter(identity => identity.enabled !== false && identity.status !== 'disabled');
                                const active = connection.id === sourceId;
                                const rowClass = 'min-h-16 gap-2 p-2 aria-[current=page]:bg-sidebar-accent';
                                const content = <ConnectionRow connection={connection} active={active} />;
                                if (identities.length > 1)
                                    return (
                                        <DropdownMenuSub key={connection.id}>
                                            <DropdownMenuSubTrigger disabled={busy || !canOpen} aria-current={active ? 'page' : undefined} className={rowClass}>
                                                {content}
                                            </DropdownMenuSubTrigger>
                                            <DropdownMenuSubContent>
                                                {identities.map(identity => (
                                                    <DropdownMenuItem key={identity.id} onSelect={() => onChoose(source, identity.id)}>
                                                        {identity.name}
                                                    </DropdownMenuItem>
                                                ))}
                                            </DropdownMenuSubContent>
                                        </DropdownMenuSub>
                                    );
                                return (
                                    <DropdownMenuItem
                                        key={connection.id}
                                        disabled={busy || !canOpen || (source.identities.length > 0 && !identities.length)}
                                        aria-current={active ? 'page' : undefined}
                                        onSelect={() => onChoose(source, identities[0]?.id)}
                                        className={rowClass}
                                    >
                                        {content}
                                    </DropdownMenuItem>
                                );
                            })
                        )}
                        {!loading &&
                            !error &&
                            !sources.length &&
                            !pluginSources.length &&
                            (canCreate ? (
                                <DropdownMenuItem onSelect={onCreate}>
                                    <Plus />
                                    {t('Add Connection')}
                                </DropdownMenuItem>
                            ) : (
                                <p className="p-2 text-sm text-muted-foreground">{t('No connections yet')}</p>
                            ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
