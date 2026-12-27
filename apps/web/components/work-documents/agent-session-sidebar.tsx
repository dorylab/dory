'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkProject } from '@dory/shared/types/work-project';
import type { WorkHistoryMatch } from '@dory/shared/types/work-turn';
import { useFormatter, useTranslations } from 'next-intl';
import { CircleAlert, Folder, FolderInput, FolderOpen, FolderPlus, LoaderCircle, MoreHorizontal, Pencil, Pin, PinOff, Plus, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';

import { workRequest } from '@/lib/work-documents/client';
import { sidebarPreview, workSidebarLists } from '@/lib/work-documents/work-sidebar';
import { useIsMobile } from '@/hooks/use-mobile';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { apiDeleteSession, apiRenameSession } from '@/app/(app)/[organization]/[connectionId]/chatbot/core/api';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';

import { ReaderWorkList } from './reader-work';
import { useWorkHistorySearch, WorkHistorySearch } from './work-history-search';
import type { useAgentSessions } from './use-agent-sessions';
import type { ProjectAction } from './work-project-dialog';

export function useAgentWorkActions(organization: string, chatId: string, onCreate: () => void, projects: WorkProject[], onMoved: (projectId: string | null) => void) {
    const client = useQueryClient();
    const t = useTranslations('WorkDocuments.Works');
    const pin = useMutation({
        mutationFn: (input: { kind: 'work' | 'project'; id: string; pinned: boolean }) => workRequest('/api/data-agent/pin', input),
        onSuccess: () => client.invalidateQueries({ queryKey: ['data-agent', organization] }),
        onError: () => toast.error(t('PinError')),
    });
    const [target, setTarget] = useState<{ work: AgentWorkSummary; action: 'rename' | 'delete' | 'move' } | null>(null);
    const [projectId, setProjectId] = useState<string | null>(null);
    const [title, setTitle] = useState('');
    const mutation = useMutation({
        mutationFn: async () => {
            if (!target) return;
            if (target.action === 'rename') await apiRenameSession({ sessionId: target.work.id, title: title.trim() });
            else if (target.action === 'move') await workRequest(`/api/chat/session/${encodeURIComponent(target.work.id)}`, { projectId });
            else await apiDeleteSession(target.work.id);
        },
        onSuccess: async () => {
            if (target?.action === 'delete') {
                if (target.work.id === chatId) onCreate();
                client.removeQueries({ queryKey: ['agent-history', organization, target.work.id] });
            }
            await client.invalidateQueries({ queryKey: ['data-agent', organization] });
            if (target?.action === 'move' && target.work.id === chatId) onMoved(projectId);
            setTarget(null);
        },
    });
    return {
        pin,
        target,
        title,
        projects,
        projectId,
        setProjectId,
        setTitle,
        mutation,
        close: () => setTarget(null),
        open: (work: AgentWorkSummary, action: 'rename' | 'delete' | 'move') => {
            mutation.reset();
            setProjectId(work.projectId ?? null);
            setTitle(work.title ?? '');
            setTarget({ work, action });
        },
    };
}
type Actions = ReturnType<typeof useAgentWorkActions>;

export function WorkTitle({ work }: { work?: AgentWorkSummary }) {
    const t = useTranslations('WorkDocuments.Works');
    return <>{work?.title || t(!work || work.titlePending ? 'New' : 'Untitled')}</>;
}

export function WorkMetadata({ work }: { work: AgentWorkSummary }) {
    const t = useTranslations('WorkDocuments.Works');
    const format = useFormatter();
    return (
        <span>
            {[
                work.needsInput ? t('NeedsInput') : t(`Status.${work.status}`),
                t('Updated', { time: format.relativeTime(new Date(work.updatedAt), new Date()) }),
                ...(['report', 'chart', 'result'] as const).filter(type => work.counts[type] > 0).map(type => t(`Counts.${type}`, { count: work.counts[type] })),
            ].join(' · ')}
        </span>
    );
}

function PinItem({ kind, item, actions }: { kind: 'work' | 'project'; item: AgentWorkSummary | WorkProject; actions: Actions }) {
    const t = useTranslations('WorkDocuments');
    const pinned = Boolean(item.pinnedAt);
    return (
        <DropdownMenuItem disabled={actions.pin.isPending} onClick={() => actions.pin.mutate({ kind, id: item.id, pinned: !pinned })}>
            {pinned ? <PinOff /> : <Pin />}
            {t(`${kind === 'project' ? 'Projects' : 'Works'}.${pinned ? 'Unpin' : 'Pin'}`)}
        </DropdownMenuItem>
    );
}

export function WorkMenu({ work, actions, disabled, compact }: { work: AgentWorkSummary; actions: Actions; disabled: boolean; compact?: boolean }) {
    const t = useTranslations('WorkDocuments.Works');
    const p = useTranslations('WorkDocuments.Projects');
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={<Button variant="ghost" size={compact ? 'icon-sm' : 'icon'} disabled={disabled} aria-label={t('Actions')} className={compact ? rowActions : undefined} />}
            >
                <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <PinItem kind="work" item={work} actions={actions} />
                <DropdownMenuItem onClick={() => actions.open(work, 'rename')}>
                    <Pencil />
                    {t('Rename')}
                </DropdownMenuItem>
                {actions.projects.length > 0 && (
                    <DropdownMenuItem disabled={work.status === 'running'} onClick={() => actions.open(work, 'move')}>
                        <FolderInput />
                        {p('Move')}
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem variant="destructive" disabled={work.status === 'running'} onClick={() => actions.open(work, 'delete')}>
                    <Trash2 />
                    {t('Delete')}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

export function WorkActionDialog({ actions, disabled, discardsDraft }: { actions: Actions; disabled: boolean; discardsDraft: boolean }) {
    const t = useTranslations('WorkDocuments.Works');
    const p = useTranslations('WorkDocuments.Projects');
    const moving = actions.target?.action === 'move';
    const deleting = actions.target?.action === 'delete';
    return (
        <Dialog
            open={Boolean(actions.target)}
            onOpenChange={open => {
                if (!open && !actions.mutation.isPending) actions.close();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{moving ? p('Move') : t(deleting ? 'Delete' : 'Rename')}</DialogTitle>
                    <DialogDescription>{moving ? p('MoveDescription') : t(deleting ? 'DeleteDescription' : 'RenameDescription')}</DialogDescription>
                    {discardsDraft && (moving || deleting) && <p className="text-sm text-destructive">{p('DiscardDraft')}</p>}
                </DialogHeader>
                {moving ? (
                    <Select
                        value={actions.projectId ?? '__ungrouped__'}
                        onValueChange={value => value !== null && actions.setProjectId(value === '__ungrouped__' ? null : value)}
                        disabled={disabled || actions.mutation.isPending}
                    >
                        <SelectTrigger aria-label={p('Destination')} className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="__ungrouped__">{p('Ungrouped')}</SelectItem>
                            {actions.projects.map(project => (
                                <SelectItem key={project.id} value={project.id}>
                                    {project.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                ) : !deleting ? (
                    <Input
                        autoFocus
                        aria-label={t('Title')}
                        maxLength={160}
                        value={actions.title}
                        onChange={event => actions.setTitle(event.target.value)}
                        onKeyDown={event => {
                            if (event.key === 'Enter' && actions.title.trim() && !disabled && !actions.mutation.isPending) actions.mutation.mutate();
                        }}
                    />
                ) : (
                    <p className="break-words text-sm">{actions.target?.work.title}</p>
                )}
                {actions.mutation.error ? (
                    <p role="alert" className="text-sm text-destructive">
                        {actions.mutation.error.message}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button variant="outline" disabled={actions.mutation.isPending} onClick={actions.close}>
                        {t('Cancel')}
                    </Button>
                    <Button
                        variant={deleting ? 'destructive' : 'default'}
                        disabled={
                            disabled || actions.mutation.isPending || (moving ? actions.projectId === (actions.target?.work.projectId ?? null) : !deleting && !actions.title.trim())
                        }
                        onClick={() => actions.mutation.mutate()}
                    >
                        {t(deleting ? 'Delete' : 'Save')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const rowActions = 'text-muted-foreground md:pointer-fine:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-popup-open:opacity-100';

function toggleItem(items: Set<string>, id: string, include = !items.has(id)) {
    const next = new Set(items);
    if (include) next.add(id);
    else next.delete(id);
    return next;
}

function WorkIndicator({ work }: { work: AgentWorkSummary }) {
    const t = useTranslations('WorkDocuments.Works');
    if (work.needsInput) {
        return (
            <span className="ml-auto shrink-0 rounded-full bg-blue-500/10 px-2 py-0.5 text-xs font-medium text-blue-700 dark:bg-blue-400/15 dark:text-blue-300">
                {t('NeedsInput')}
            </span>
        );
    }
    if (work.status === 'running') return <LoaderCircle className="ml-auto size-3.5 shrink-0 motion-safe:animate-spin" aria-label={t('Status.running')} />;
    if (work.status === 'failed' || work.status === 'partial') {
        return (
            <CircleAlert
                className={`ml-auto size-3.5 shrink-0 ${work.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                aria-label={t(`Status.${work.status}`)}
            />
        );
    }
    if (work.status === 'completed' && work.unreadRequestId) {
        return <span role="img" aria-label={t('Unread')} className="ml-auto size-2 shrink-0 rounded-full bg-blue-500 dark:bg-blue-400" />;
    }
    return null;
}

type RecentsPage = ReturnType<typeof useAgentSessions>['recents'];

function RecentsFooter({ page, scrollArea }: { page: RecentsPage; scrollArea: RefObject<HTMLDivElement | null> }) {
    const t = useTranslations('WorkDocuments.Works');
    const end = useRef<HTMLDivElement>(null);
    const { fetching, failed, load } = page;
    useEffect(() => {
        const element = end.current;
        if (!element || !scrollArea.current || fetching || failed) return;
        // Start fetching with about six rows left in the sidebar or mobile popover.
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (entry.isIntersecting) void load({ cancelRefetch: false });
            },
            { root: scrollArea.current, rootMargin: '0px 0px 192px 0px' },
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, [scrollArea, fetching, failed, load]);

    if (failed && !page.loading) {
        return (
            <Button variant="ghost" size="sm" disabled={fetching} className="w-full" onClick={() => void load()}>
                {t('Retry')}
            </Button>
        );
    }
    return <div ref={end} className="h-px" aria-hidden="true" />;
}

export function AgentSessionSidebar({
    sharedWork,
    onSharedWork,
    works,
    recentsPage,
    loading,
    chatId,
    disabled,
    hidden = false,
    readOnly,
    onCreate,
    onSelect,
    onLocate,
    onProjectAction,
    projectId,
    busy,
    actions,
}: {
    sharedWork?: string | null;
    onSharedWork?: (value: string) => void;
    works: AgentWorkSummary[];
    recentsPage: RecentsPage;
    loading: boolean;
    chatId: string;
    disabled: boolean;
    hidden?: boolean;
    readOnly: boolean;
    onCreate: (projectId?: string) => void;
    onProjectAction: (action: ProjectAction) => void;
    projectId: string | null;
    busy: boolean;
    onSelect: (id: string) => void;
    onLocate?: (match: WorkHistoryMatch) => void;
    actions: Actions;
}) {
    const t = useTranslations('WorkDocuments.Works');
    const p = useTranslations('WorkDocuments.Projects');
    const [search, setSearch] = useState('');
    const [scopeId, setScopeId] = useState<string>();
    const [searchIndex, setSearchIndex] = useState(0);
    const mobile = useIsMobile();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    const [expandedLists, setExpandedLists] = useState<Set<string>>(() => new Set());
    const input = useRef<HTMLInputElement>(null);
    const scrollArea = useRef<HTMLDivElement>(null);
    const highlighted = useRef<HTMLDivElement>(null);
    const query = search.trim().toLocaleLowerCase();
    const scope = actions.projects.find(project => project.id === scopeId);
    const searching = Boolean(query || scope);
    const history = useWorkHistorySearch(onLocate ? query : '', scope?.id, recentsPage);
    const { pinned, groups, recents } = workSidebarLists(actions.projects, works, query, scope, recentsPage.ids, history.works);
    const projects = sidebarPreview(groups, searching || expandedLists.has('projects'), ({ project }) => Boolean(project.pinnedAt) || project.id === projectId);
    const results = query ? [...groups.flatMap(group => group.rows), ...recents] : [];
    const count = results.length + history.rows.length;
    const index = Math.min(searchIndex, count - 1);
    const highlightedId = results[index]?.work.id;
    const emptyList = !pinned.length && !recents.length && (scope ? !groups[0]?.rows.length : !groups.length);

    useEffect(() => {
        if (highlightedId) highlighted.current?.scrollIntoView({ block: 'nearest' });
    }, [highlightedId, query]);

    const updateSearch = (value: string, project: string | null = scope?.id ?? null) => {
        setSearch(value);
        setScopeId(project ?? undefined);
        setSearchIndex(0);
    };
    const clearScope = () => {
        updateSearch(search, null);
        input.current?.focus();
    };
    const select = (work: AgentWorkSummary) => {
        const id = work.projectId;
        if (id && searching) setCollapsed(previous => toggleItem(previous, id, false));
        onSelect(work.id);
        setMobileOpen(false);
    };
    const locate = (match: WorkHistoryMatch) => {
        const id = works.find(work => work.id === match.sessionId)?.projectId;
        if (id) setCollapsed(previous => toggleItem(previous, id, false));
        setMobileOpen(false);
        onLocate?.(match);
    };
    const projectAction = (target: ProjectAction) => {
        if (target.action === 'create') updateSearch('', null);
        setMobileOpen(false);
        onProjectAction(target);
    };
    const startWork = (id?: string) => {
        if (id) setCollapsed(previous => toggleItem(previous, id, false));
        updateSearch('', null);
        onCreate(id);
        setMobileOpen(false);
    };
    const showMore = (key: string) => (
        <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start px-2 font-normal text-muted-foreground"
            aria-expanded={expandedLists.has(key)}
            onClick={() => setExpandedLists(previous => toggleItem(previous, key))}
        >
            {t(expandedLists.has(key) ? 'ShowLess' : 'ShowMore')}
        </Button>
    );
    const renderWork = ({ work, matchedOutput }: (typeof results)[number]) => {
        const current = work.id === chatId;
        const active = highlightedId === work.id;
        const projectName = work.pinnedAt && !searching && actions.projects.find(project => project.id === work.projectId)?.name;
        return (
            <div
                key={work.id}
                ref={active ? highlighted : undefined}
                className={`group/row flex items-center rounded-md ${current ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'} ${active ? 'ring-1 ring-inset ring-ring' : ''}`}
            >
                <Tooltip>
                    <TooltipTrigger
                        delay={500}
                        render={
                            <button
                                type="button"
                                disabled={disabled}
                                aria-current={current ? 'page' : undefined}
                                className="min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
                                onClick={() => select(work)}
                            />
                        }
                    >
                        <span className="flex items-center gap-1.5">
                            {work.pinnedAt && searching && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label={t('Pinned')} />}
                            <span className="truncate">
                                <WorkTitle work={work} />
                            </span>
                            <WorkIndicator work={work} />
                        </span>
                        {projectName && <span className="block truncate text-xs text-muted-foreground">{projectName}</span>}
                        {matchedOutput && <span className="block truncate text-xs text-primary">{matchedOutput}</span>}
                    </TooltipTrigger>
                    <TooltipContent side="right" className="max-w-72 break-words">
                        <div className="font-medium">
                            <WorkTitle work={work} />
                        </div>
                        <WorkMetadata work={work} />
                    </TooltipContent>
                </Tooltip>
                <WorkMenu compact work={work} actions={actions} disabled={disabled || readOnly} />
            </div>
        );
    };
    const renderList = (key: string, rows: typeof results) => {
        const list = sidebarPreview(rows, searching || expandedLists.has(key), ({ work }) => work.id === chatId);
        return (
            <>
                {list.items.map(renderWork)}
                {!searching && list.canToggle && showMore(key)}
            </>
        );
    };
    const renderProject = ({ project, rows, empty, running }: (typeof groups)[number]) => {
        const expanded = Boolean(query) || !collapsed.has(project.id);
        const FolderIcon = expanded ? FolderOpen : Folder;
        const active = project.id === projectId;
        return (
            <section key={project.id} aria-label={project.name} className="mb-1">
                <div className={`group/row flex items-center rounded-md hover:bg-accent/50 ${active ? 'text-foreground' : 'text-muted-foreground'}`}>
                    <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={p('Toggle', { name: project.name })}
                        disabled={Boolean(query)}
                        onClick={() => setCollapsed(previous => toggleItem(previous, project.id))}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-2 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                    >
                        <FolderIcon className={`size-4 shrink-0 ${active ? 'text-primary' : ''}`} />
                        <span className="truncate">{project.name}</span>
                        {project.pinnedAt && <Pin className="size-3.5 shrink-0" aria-label={t('Pinned')} />}
                    </button>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        className={rowActions}
                        disabled={disabled || readOnly}
                        aria-label={p('NewWork', { name: project.name })}
                        title={p('NewWork', { name: project.name })}
                        onClick={() => startWork(project.id)}
                    >
                        <Plus className="size-4" />
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={<Button variant="ghost" size="icon-sm" className={rowActions} aria-label={p('Actions', { name: project.name })} disabled={disabled} />}
                        >
                            <MoreHorizontal className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {!readOnly && <PinItem kind="project" item={project} actions={actions} />}
                            <DropdownMenuItem
                                onClick={() => {
                                    updateSearch('', project.id);
                                    requestAnimationFrame(() => input.current?.focus());
                                }}
                            >
                                <Search />
                                {p('Search')}
                            </DropdownMenuItem>
                            {!readOnly && (
                                <>
                                    <DropdownMenuItem onClick={() => projectAction({ action: 'edit', project })}>
                                        <Pencil />
                                        {p('Edit')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem variant="destructive" disabled={running || (active && busy)} onClick={() => projectAction({ action: 'delete', project })}>
                                        <Trash2 />
                                        {p('Delete')}
                                    </DropdownMenuItem>
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
                {expanded && (
                    <div className="ml-5.5">
                        {rows.length ? renderList('project:' + project.id, rows) : <p className="px-2 py-1.5 text-xs text-muted-foreground">{p(empty ? 'Empty' : 'AllPinned')}</p>}
                    </div>
                )}
            </section>
        );
    };
    const content = (
        <>
            <div className="flex items-center justify-between p-3">
                <h2 className="text-sm font-semibold">{t('Heading')}</h2>
                <Button size="icon" variant="ghost" disabled={disabled || readOnly} aria-label={t('New')} title={t('New')} onClick={() => startWork()}>
                    <Plus className="size-4" />
                </Button>
            </div>
            <div className="relative mx-3 mb-2">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                    ref={input}
                    className={search ? 'pr-8 pl-8' : 'pl-8'}
                    placeholder={t('Search')}
                    aria-label={t('Search')}
                    maxLength={160}
                    value={search}
                    onChange={event => updateSearch(event.target.value)}
                    onKeyDown={event => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === 'Escape' && (search || scope)) {
                            event.preventDefault();
                            event.stopPropagation();
                            if (search) updateSearch('');
                            else clearScope();
                            return;
                        }
                        if (disabled || !query || !count) return;
                        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault();
                            setSearchIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
                        } else if (event.key === 'Enter') {
                            event.preventDefault();
                            if (index < results.length) select(results[index].work);
                            else locate(history.rows[index - results.length]);
                        }
                    }}
                />
                {search && (
                    <Button
                        size="icon-xs"
                        variant="ghost"
                        className="absolute top-1.5 right-1.5 text-muted-foreground"
                        aria-label={t('ClearSearch')}
                        onClick={() => {
                            updateSearch('');
                            input.current?.focus();
                        }}
                    >
                        <X />
                    </Button>
                )}
            </div>
            {scope && (
                <div className="mx-3 mb-1 flex max-w-[calc(100%_-_1.5rem)] items-center gap-1.5 self-start rounded-md bg-muted py-0.5 pr-0.5 pl-2 text-xs">
                    <Folder className="size-3.5 shrink-0" />
                    <span className="truncate">{scope.name}</span>
                    <Button variant="ghost" size="icon-xs" title={p('ClearScope')} aria-label={p('ClearScope')} onClick={clearScope}>
                        <X />
                    </Button>
                </div>
            )}
            <div ref={scrollArea} className="min-h-0 flex-1 overflow-auto p-2">
                {!scope && onSharedWork && (
                    <ReaderWorkList
                        active={sharedWork ?? null}
                        query={query}
                        disabled={disabled}
                        onSelect={value => {
                            onSharedWork(value);
                            setMobileOpen(false);
                        }}
                    />
                )}
                {pinned.length > 0 && (
                    <section aria-label={t('Pinned')} className="mb-3">
                        <h3 className="mb-1 flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
                            <Pin className="size-3.5" />
                            {t('Pinned')}
                        </h3>
                        {pinned.map(renderWork)}
                    </section>
                )}
                {scope ? (
                    <section aria-label={scope.name}>{groups[0]?.rows.map(renderWork)}</section>
                ) : (
                    (!query || groups.length > 0) && (
                        <section aria-label={p('Heading')}>
                            <div className="mb-1 flex items-center justify-between pl-2">
                                <h3 className="text-xs font-medium text-muted-foreground">{p('Heading')}</h3>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title={p('Create')}
                                    aria-label={p('Create')}
                                    disabled={disabled || readOnly || loading}
                                    onClick={() => projectAction({ action: 'create' })}
                                >
                                    <FolderPlus className="size-4" />
                                </Button>
                            </div>
                            {projects.items.map(renderProject)}
                            {!query && projects.canToggle && showMore('projects')}
                        </section>
                    )
                )}
                {recents.length > 0 && (
                    <section aria-label={t('Recents')} aria-busy={!searching && recentsPage.loading} className="mt-3">
                        <h3 className="mb-1 px-2 py-1.5 text-xs font-medium text-muted-foreground">{t('Recents')}</h3>
                        {recents.map(renderWork)}
                        {!searching && recentsPage.hasMore && <RecentsFooter page={recentsPage} scrollArea={scrollArea} />}
                    </section>
                )}
                {history.rows.length > 0 && (
                    <WorkHistorySearch rows={history.rows} disabled={disabled} activeIndex={index - results.length} scoped={Boolean(scope)} onSelect={locate} />
                )}
                {history.error && (
                    <p role="alert" className="p-2 text-xs text-muted-foreground">
                        {t('HistoryError')}
                    </p>
                )}
                {loading || history.loading ? (
                    <DelayedLoader variant={loading ? 'skeleton' : 'spinner'} className="p-3" label={t('Loading')} />
                ) : emptyList && !history.rows.length && !history.error ? (
                    <p className="p-3 text-sm text-muted-foreground">{query ? t('NoMatches') : scope ? p('Empty') : t('Empty')}</p>
                ) : null}
            </div>
            {!searching && recentsPage.loading && (
                <div role="status" className="flex h-9 shrink-0 items-center justify-center gap-1.5 border-t text-xs text-muted-foreground">
                    <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
                    {t('Loading')}
                </div>
            )}
        </>
    );
    if (hidden) return null;
    if (!mobile) {
        return (
            <aside aria-label={t('Heading')} className="hidden h-full w-72 shrink-0 flex-col border-r md:flex">
                {content}
            </aside>
        );
    }
    return (
        <div className="border-b p-2 md:hidden">
            <Popover
                open={mobileOpen}
                onOpenChange={(next, details) => {
                    if (details.reason === 'escape-key' && details.event.target === input.current && (search || scope)) {
                        details.cancel();
                        return;
                    }
                    setMobileOpen(next);
                }}
            >
                <PopoverTrigger render={<Button variant="ghost" />}>{t('Heading')}</PopoverTrigger>
                <PopoverContent align="start" className="flex max-h-[70dvh] w-[min(22rem,calc(100vw-2rem))] flex-col p-0">
                    {content}
                </PopoverContent>
            </Popover>
        </div>
    );
}
