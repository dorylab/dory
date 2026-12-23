'use client';

import { useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { User } from 'better-auth';
import BoringAvatar from 'boring-avatars';
import { Check, ChevronRight, ChevronsUpDown, Plus, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ConnectionListItem } from '@dory/shared/types/connections';

import type { AppPreview } from '@/lib/apps/http';
import { useServerApps } from '@/lib/apps/transport';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { executeActionClient } from '@/lib/actions/client';
import { getOrganizationAccess, listOrganizations, type OrganizationAccessSummary, type OrganizationSummary } from '@/lib/organization/api';
import { CreateTeamForm } from '@/components/create-team-form';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { TeamPlanBadge, useTeamPlan } from '@/components/team-plan-badge';
import { Command, CommandInput, CommandItem, CommandList } from '@/registry/new-york-v4/ui/command';
import { Kbd } from '@/registry/new-york-v4/ui/kbd';
import { Separator } from '@/registry/new-york-v4/ui/separator';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/registry/new-york-v4/ui/sidebar';
import { ConnectionRow, SourceRow, WorkspaceIcon } from './source-row';

export type DirectoryOrganization = Pick<OrganizationSummary, 'id' | 'slug' | 'name'>;

type Choose = (team: DirectoryOrganization, source?: ConnectionListItem, identityId?: string, page?: string, plugin?: AppPreview) => void;

type CurrentDirectory = {
    sources?: ConnectionListItem[];
    permissions?: OrganizationAccessSummary['permissions'];
    error: Error | null;
};

type DirectoryProps = {
    user: User | null;
    current: OrganizationAccessSummary['organization'];
    currentDirectory: CurrentDirectory;
    currentSourceId?: string;
    currentSource?: string | null;
    open: boolean;
    busy: boolean;
    onOpenChange: (open: boolean) => void;
    onChoose: Choose;
    onCreateConnection: () => void;
};

function DirectoryPlanBadge({ teamId, userId, id }: { teamId: string; userId?: string; id: string }) {
    const plan = useTeamPlan(teamId, userId);
    return <TeamPlanBadge id={id} plan={plan} />;
}

function TeamMark({ teamId }: { teamId: string }) {
    return <BoringAvatar aria-hidden="true" name={teamId} variant="bauhaus" size={20} className="size-5 shrink-0" />;
}

function SourceList({
    team,
    userId,
    active,
    currentDirectory,
    currentSourceId,
    busy,
    onChoose,
    onCreateConnection,
}: {
    team: DirectoryOrganization;
    userId: string;
    active: boolean;
    currentDirectory: CurrentDirectory;
    currentSourceId?: string;
    busy: boolean;
    onChoose: Choose;
    onCreateConnection: () => void;
}) {
    const t = useTranslations('TeamNavigation');
    const labels = useTranslations('Connections');
    const server = useServerApps();
    const preview = useQuery({
        queryKey: ['apps-preview', team.id, userId],
        queryFn: () => server!.preview(team.id),
        enabled: Boolean(server),
        retry: false,
        staleTime: 30_000,
    });
    const [expanded, setExpanded] = useState<string | null>(null);
    const query = useQuery({
        queryKey: ['organization-source-preview', userId, team.id],
        retry: false,
        enabled: !active,
        refetchOnMount: 'always',
        queryFn: async ({ signal }) => {
            const access = await getOrganizationAccess(team.id);
            if (!access.isMember || access.organizationId !== team.id || access.userId !== userId) throw new Error(t('NoSourceAccess'));
            const permissions = access.permissions;
            if (!permissions.connection.read || !permissions.workspace.read) return { permissions, sources: [] };
            signal.throwIfAborted();
            const result = await executeActionClient<{ connections: ConnectionListItem[] }>('connection.list', {}, { organizationId: team.id, signal });
            return { permissions, sources: result.connections };
        },
    });
    const error = active ? currentDirectory.error : query.error;
    if (error)
        return (
            <p role="alert" className="p-2 text-sm text-muted-foreground">
                {error.message}
            </p>
        );
    const { permissions, sources } = (active ? currentDirectory : query.data) ?? {};
    if (!permissions || (!active && !query.isFetchedAfterMount)) return <DelayedLoader className="h-9" />;
    if (!permissions.connection.read || !permissions.workspace.read) return <p className="p-2 text-sm text-muted-foreground">{t('NoSourceAccess')}</p>;
    if (!sources) return <DelayedLoader className="h-9" />;
    const plugins = permissions.data?.read && preview.isSuccess ? preview.data : [];
    const page = permissions.sql?.read ? 'sql-console' : permissions.data?.read ? 'explorer' : permissions.work?.read ? 'chatbot' : undefined;
    return (
        <>
            <Button
                variant="ghost"
                disabled={busy}
                className="h-auto w-full justify-start gap-2 p-2 text-muted-foreground has-[>svg]:px-2"
                onClick={() => onChoose(team, undefined, undefined, 'connections')}
            >
                <WorkspaceIcon />
                {t('AllSources')}
            </Button>
            <Separator className="-mx-1 my-1 w-auto!" />
            <div>
                {!sources.length && !plugins.length && <p className="p-2 text-sm text-muted-foreground">{labels('No connections yet')}</p>}
                {sources.map(source => {
                    const identities = source.identities.filter(identity => identity.enabled !== false && identity.status !== 'disabled');
                    const multiple = identities.length > 1;
                    const isCurrent = active && source.connection.id === currentSourceId;
                    return (
                        <div key={source.connection.id}>
                            <Button
                                variant="ghost"
                                className="h-auto min-h-16 w-full justify-start gap-2 p-2 aria-[current=page]:bg-sidebar-accent has-[>svg]:px-2"
                                disabled={busy || !page || (source.identities.length > 0 && !identities.length)}
                                aria-label={source.connection.name || labels('Unnamed connection')}
                                aria-current={isCurrent ? 'page' : undefined}
                                aria-expanded={multiple ? expanded === source.connection.id : undefined}
                                onClick={() =>
                                    multiple ? setExpanded(expanded === source.connection.id ? null : source.connection.id) : onChoose(team, source, identities[0]?.id, page)
                                }
                            >
                                <ConnectionRow connection={source.connection} active={isCurrent} />
                                {multiple && <ChevronRight className="size-4 shrink-0" />}
                            </Button>
                            {multiple &&
                                expanded === source.connection.id &&
                                identities.map(identity => (
                                    <Button
                                        key={identity.id}
                                        variant="ghost"
                                        disabled={busy}
                                        className="w-full justify-start pl-8"
                                        onClick={() => onChoose(team, source, identity.id, page)}
                                    >
                                        {identity.name}
                                    </Button>
                                ))}
                        </div>
                    );
                })}
                {plugins.map(plugin => (
                    <Button
                        key={plugin.id}
                        variant="ghost"
                        className="h-auto min-h-16 w-full justify-start gap-2 p-2 aria-[current=page]:bg-sidebar-accent has-[>svg]:px-2"
                        disabled={busy}
                        aria-label={plugin.name}
                        aria-current={active && currentSourceId === plugin.id ? 'page' : undefined}
                        onClick={() => onChoose(team, undefined, undefined, undefined, plugin)}
                    >
                        <SourceRow
                            type={plugin.driverId}
                            icon={plugin.icon}
                            name={plugin.name}
                            detail={plugin.driverId}
                            status={active && currentSourceId === plugin.id ? 'ok' : 'unknown'}
                            active={active && currentSourceId === plugin.id}
                        />
                    </Button>
                ))}
                {!sources.length && !plugins.length && active && permissions.connection.create && (
                    <Button variant="ghost" onClick={onCreateConnection}>
                        <Plus />
                        {labels('Add Connection')}
                    </Button>
                )}
            </div>
        </>
    );
}

export function OrganizationDirectory({ user, current, currentDirectory, currentSourceId, currentSource, open, busy, onOpenChange, onChoose, onCreateConnection }: DirectoryProps) {
    const t = useTranslations('TeamNavigation');
    const sidebar = useTranslations('AppSidebar');
    const common = useTranslations('Common');
    const { isMobile, state } = useSidebar();
    const directoryId = useId();
    const [creating, setCreating] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const [search, setSearch] = useState('');
    const [highlighted, setHighlighted] = useState('');
    const [showPreview, setShowPreview] = useState(false);
    const searchBox = useRef<HTMLInputElement>(null);
    const popover = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLElement>(null);
    const anonymous = isAnonymousUser(user);
    const query = useQuery({ queryKey: ['organization-list', user?.id], queryFn: listOrganizations, staleTime: 30_000, enabled: open && Boolean(user) && !anonymous });
    const teams = anonymous && current ? [{ id: current.id, name: current.name || current.id, slug: current.slug || current.id }] : (query.data ?? []);
    const matching = teams.filter(team => team.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
    const preview = showPreview ? matching.find(team => team.id === highlighted) : undefined;
    const label = current?.name || sidebar('WorkspaceTitle');
    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <Popover
                    open={open}
                    onOpenChange={next => {
                        if (!next) {
                            setHighlighted('');
                            setShowPreview(false);
                            setSearch('');
                        }
                        onOpenChange(next);
                    }}
                >
                    <PopoverTrigger asChild>
                        <SidebarMenuButton
                            ref={trigger}
                            className="h-10 gap-2 data-[state=open]:bg-sidebar-accent group-data-[collapsible=icon]:p-0! [&>svg:first-child]:size-7"
                            aria-label={sidebar('SwitchOrganization')}
                            aria-describedby={directoryId}
                            title={label}
                            disabled={!current}
                        >
                            {current ? <TeamMark teamId={current.id} /> : <Users aria-hidden className="size-5 shrink-0" />}
                            <span className="grid min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
                                <span id={directoryId} className="truncate font-semibold">
                                    {label}
                                </span>
                                {currentSource && <span className="truncate text-xs text-muted-foreground">{currentSource}</span>}
                            </span>
                            <ChevronsUpDown className="ml-auto size-4 shrink-0 group-data-[collapsible=icon]:hidden" />
                        </SidebarMenuButton>
                    </PopoverTrigger>
                    <PopoverContent
                        align="start"
                        side={!isMobile && state === 'collapsed' ? 'right' : 'bottom'}
                        aria-label={sidebar('SwitchOrganization')}
                        ref={popover}
                        tabIndex={-1}
                        onCloseAutoFocus={event => {
                            if (creating) event.preventDefault();
                        }}
                        onOpenAutoFocus={event => {
                            event.preventDefault();
                            (isMobile ? popover.current : searchBox.current)?.focus();
                        }}
                        className="flex max-h-[var(--radix-popover-content-available-height)] w-auto max-w-[calc(100vw-1rem)] flex-col overflow-y-auto p-0 sm:flex-row"
                    >
                        <div className="flex min-h-0 w-[19rem] max-w-full flex-col">
                            <Command label={t('Search')} value={highlighted} onValueChange={setHighlighted} shouldFilter={false} loop className="h-auto flex-1 rounded-none">
                                <div className="relative shrink-0 sm:**:data-[slot=command-input-wrapper]:h-12">
                                    <CommandInput
                                        ref={searchBox}
                                        placeholder={t('SearchPlaceholder')}
                                        className="pr-8"
                                        value={search}
                                        onValueChange={value => {
                                            setSearch(value);
                                            setShowPreview(false);
                                        }}
                                        onKeyDown={event => {
                                            if (event.nativeEvent.isComposing) return;
                                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setShowPreview(true);
                                            if (event.key === 'ArrowRight' && highlighted && event.currentTarget.selectionStart === search.length) {
                                                event.preventDefault();
                                                setShowPreview(true);
                                                requestAnimationFrame(() => panel.current?.focus());
                                            }
                                        }}
                                    />
                                    {!isMobile && (
                                        <Kbd aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 -translate-y-1/2 text-[10px]">
                                            Esc
                                        </Kbd>
                                    )}
                                </div>
                                <div data-preview={Boolean(preview)} className="flex min-h-48 flex-1 flex-col max-sm:data-[preview=true]:min-h-0">
                                    <CommandList label={sidebar('SwitchOrganization')} className="max-h-80 p-1.5 sm:pt-1.25">
                                        {matching.map(team => (
                                            <div
                                                key={team.id}
                                                className="relative"
                                                onPointerEnter={event => {
                                                    if (event.pointerType === 'mouse') {
                                                        setHighlighted(team.id);
                                                        setShowPreview(true);
                                                    }
                                                }}
                                            >
                                                <CommandItem
                                                    value={team.id}
                                                    aria-label={team.name}
                                                    aria-describedby={directoryId + '-' + team.id}
                                                    aria-current={team.id === current?.id || undefined}
                                                    disabled={busy}
                                                    onSelect={() => onChoose(team)}
                                                    className="min-h-16 rounded-md pr-10 [&>svg:first-child]:size-6"
                                                >
                                                    <TeamMark teamId={team.id} />
                                                    <span className="min-w-0 truncate" title={team.name}>
                                                        {team.name}
                                                    </span>
                                                    <DirectoryPlanBadge id={directoryId + '-' + team.id} teamId={team.id} userId={user?.id} />
                                                    {team.id === current?.id && <Check className="ml-auto size-4 shrink-0" />}
                                                </CommandItem>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    tabIndex={-1}
                                                    className="absolute inset-y-0 right-0 h-full hover:bg-transparent dark:hover:bg-transparent"
                                                    aria-label={t('ShowSources', { name: team.name })}
                                                    aria-expanded={preview?.id === team.id}
                                                    onClick={() => {
                                                        setHighlighted(team.id);
                                                        setShowPreview(true);
                                                    }}
                                                >
                                                    <ChevronRight />
                                                </Button>
                                            </div>
                                        ))}
                                    </CommandList>
                                    {user && !anonymous && teams.length === 1 && matching.length === 1 && !search.trim() && !(isMobile && preview) && (
                                        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-6 text-center text-muted-foreground">
                                            <Users aria-hidden className="size-5" />
                                            <p className="max-w-60 text-balance text-sm leading-5">{t('SingleTeamHint')}</p>
                                        </div>
                                    )}
                                    {!matching.length &&
                                        (query.isPending && !anonymous ? (
                                            <DelayedLoader className="h-9" />
                                        ) : (
                                            <p role="status" className="px-3 pb-3 text-sm text-muted-foreground">
                                                {query.isError ? common('error') : common('noData')}
                                            </p>
                                        ))}
                                </div>
                            </Command>
                            {user && !anonymous && (
                                <>
                                    <Separator />
                                    <div className="shrink-0 p-1.5">
                                        <Button
                                            variant="ghost"
                                            className="h-auto w-full justify-start px-2 py-3 text-left whitespace-normal has-[>svg]:px-2"
                                            aria-labelledby={directoryId + '-create'}
                                            aria-describedby={directoryId + '-create-hint'}
                                            onClick={() => {
                                                setCreating(true);
                                                setSearch('');
                                                setHighlighted('');
                                                setShowPreview(false);
                                                onOpenChange(false);
                                            }}
                                        >
                                            <Plus aria-hidden className="size-5 text-muted-foreground" />
                                            <span className="min-w-0 space-y-0.5">
                                                <span id={directoryId + '-create'} className="block">
                                                    {t('Create')}
                                                </span>
                                                <span id={directoryId + '-create-hint'} className="block text-xs font-normal leading-5 text-muted-foreground">
                                                    {t('CreateHint')}
                                                </span>
                                            </span>
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                        {preview && user && (
                            <section
                                ref={panel}
                                tabIndex={-1}
                                aria-label={sidebar('DataSources')}
                                onKeyDown={event => {
                                    if (event.key === 'ArrowLeft') {
                                        event.preventDefault();
                                        searchBox.current?.focus();
                                    }
                                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                        const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
                                        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                                        event.preventDefault();
                                        buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1) + buttons.length) % buttons.length]?.focus();
                                    }
                                }}
                                className="w-full shrink-0 overflow-y-auto border-t p-1 sm:w-70 sm:border-t-0 sm:border-l"
                            >
                                <SourceList
                                    key={preview.id}
                                    team={preview}
                                    userId={user.id}
                                    active={preview.id === current?.id}
                                    currentDirectory={currentDirectory}
                                    currentSourceId={currentSourceId}
                                    busy={busy}
                                    onChoose={onChoose}
                                    onCreateConnection={onCreateConnection}
                                />
                            </section>
                        )}
                    </PopoverContent>
                </Popover>
                {user && !anonymous && (
                    <Dialog open={creating} onOpenChange={setCreating}>
                        <DialogContent
                            className="sm:max-w-sm"
                            onCloseAutoFocus={event => {
                                event.preventDefault();
                                trigger.current?.focus();
                            }}
                        >
                            <DialogHeader>
                                <DialogTitle>{t('Create')}</DialogTitle>
                                <DialogDescription>{t('CreateHint')}</DialogDescription>
                            </DialogHeader>
                            <CreateTeamForm onCancel={() => setCreating(false)} onCreated={slug => window.location.assign('/' + encodeURIComponent(slug))} />
                        </DialogContent>
                    </Dialog>
                )}
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
