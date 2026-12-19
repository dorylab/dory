'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkProject } from '@dory/shared/types/work-project';
import { useFormatter, useTranslations } from 'next-intl';
import { ChevronRight, Folder, FolderOpen, FolderPlus, MoreHorizontal, Plus, Search } from 'lucide-react';

import { apiDeleteSession, apiRenameSession } from '@/app/(app)/[organization]/[connectionId]/chatbot/core/api';
import { searchWorks } from '@/lib/work-documents/work-summary';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import type { ProjectAction } from './work-project-dialog';

export function useAgentWorkActions(organization: string, chatId: string, onCreate: () => void, projects: WorkProject[], onMoved: (projectId: string | null) => void) {
    const client = useQueryClient();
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
                t(`Status.${work.status}`),
                t('Updated', { time: format.relativeTime(new Date(work.updatedAt), new Date()) }),
                ...(['report', 'chart', 'result'] as const).filter(type => work.counts[type] > 0).map(type => t(`Counts.${type}`, { count: work.counts[type] })),
            ].join(' · ')}
        </span>
    );
}

export function WorkMenu({ work, actions, disabled }: { work: AgentWorkSummary; actions: Actions; disabled: boolean }) {
    const t = useTranslations('WorkDocuments.Works');
    const p = useTranslations('WorkDocuments.Projects');
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" disabled={disabled} aria-label={t('Actions')}>
                    <MoreHorizontal className="size-4" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => actions.open(work, 'rename')}>{t('Rename')}</DropdownMenuItem>
                {actions.projects.length > 0 && (
                    <DropdownMenuItem disabled={work.status === 'running'} onSelect={() => actions.open(work, 'move')}>
                        {p('Move')}
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem className="text-destructive" disabled={work.status === 'running'} onSelect={() => actions.open(work, 'delete')}>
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
                        onValueChange={value => actions.setProjectId(value === '__ungrouped__' ? null : value)}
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

export function AgentSessionSidebar({
    works,
    loading,
    chatId,
    disabled,
    hidden = false,
    readOnly,
    onCreate,
    onSelect,
    onProjectAction,
    projectId,
    busy,
    actions,
}: {
    works: AgentWorkSummary[];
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
    actions: Actions;
}) {
    const t = useTranslations('WorkDocuments.Works');
    const [search, setSearch] = useState('');
    const [searchIndex, setSearchIndex] = useState(0);
    const [mobileOpen, setMobileOpen] = useState(false);
    const p = useTranslations('WorkDocuments.Projects');
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    const toggle = (id: string, expand = false) =>
        setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(id) || expand) next.delete(id);
            else next.add(id);
            return next;
        });
    const query = search.trim().toLocaleLowerCase();
    const groups = actions.projects
        .map(project => {
            const members = works.filter(work => work.projectId === project.id);
            const matches = project.name.toLocaleLowerCase().includes(query);
            return {
                project,
                matches,
                running: members.some(work => work.status === 'running') || (project.id === projectId && busy),
                rows: searchWorks(members, matches ? '' : query),
            };
        })
        .filter(group => group.matches || group.rows.length);
    const ungrouped = searchWorks(
        works.filter(work => !work.projectId),
        query,
    );
    const results = [...groups.flatMap(group => group.rows), ...ungrouped];
    const select = (work: AgentWorkSummary) => {
        if (work.projectId) toggle(work.projectId, true);
        onSelect(work.id);
        setMobileOpen(false);
    };
    const projectAction = (target: ProjectAction) => {
        if (target.action === 'create') setSearch('');
        setMobileOpen(false);
        onProjectAction(target);
    };
    const startProjectWork = (id: string) => {
        toggle(id, true);
        setSearch('');
        onCreate(id);
        setMobileOpen(false);
    };
    const renderWork = ({ work, matchedOutput }: (typeof results)[number]) => (
        <div
            key={work.id}
            className={`mb-1 flex items-start rounded-lg ${work.id === chatId ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'} ${query && results[searchIndex]?.work.id === work.id ? 'ring-1 ring-ring' : ''}`}
        >
            <button
                type="button"
                disabled={disabled}
                aria-current={work.id === chatId ? 'page' : undefined}
                className="min-w-0 flex-1 cursor-pointer rounded-lg p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
                onClick={() => select(work)}
            >
                <span className="block truncate text-sm font-medium">
                    <WorkTitle work={work} />
                </span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    <WorkMetadata work={work} />
                </span>
                {matchedOutput ? <span className="mt-1 block truncate text-xs text-primary">{matchedOutput}</span> : null}
            </button>
            <WorkMenu work={work} actions={actions} disabled={disabled || readOnly} />
        </div>
    );
    const content = (
        <>
            <div className="flex items-center justify-between p-3">
                <h2 className="text-sm font-semibold">{t('Heading')}</h2>
                <Button
                    size="icon"
                    variant="ghost"
                    disabled={disabled || readOnly}
                    aria-label={t('New')}
                    title={t('New')}
                    onClick={() => {
                        onCreate();
                        setMobileOpen(false);
                    }}
                >
                    <Plus className="size-4" />
                </Button>
            </div>
            <div className="relative mx-3 mb-3">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                    className="pl-8"
                    placeholder={t('Search')}
                    aria-label={t('Search')}
                    value={search}
                    onChange={event => {
                        setSearch(event.target.value);
                        setSearchIndex(0);
                    }}
                    onKeyDown={event => {
                        if (disabled || !search.trim() || !results.length) return;
                        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault();
                            setSearchIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
                        } else if (event.key === 'Enter') {
                            event.preventDefault();
                            select(results[Math.min(searchIndex, results.length - 1)].work);
                        }
                    }}
                />
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-2">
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
                {groups.map(({ project, rows, running }) => {
                    const expanded = Boolean(query) || !collapsed.has(project.id);
                    const FolderIcon = expanded ? FolderOpen : Folder;
                    const active = project.id === projectId;
                    return (
                        <section key={project.id} aria-label={project.name} className="mb-1">
                            <div className={`flex items-center rounded-md hover:bg-accent/50 ${active ? 'text-foreground' : 'text-muted-foreground'}`}>
                                <button
                                    type="button"
                                    aria-expanded={expanded}
                                    aria-label={p('Toggle', { name: project.name })}
                                    className="flex h-8 w-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                                    disabled={Boolean(query)}
                                    onClick={() => toggle(project.id)}
                                >
                                    <ChevronRight className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`} />
                                </button>
                                <button
                                    type="button"
                                    aria-label={project.name}
                                    title={p('NewWork', { name: project.name })}
                                    disabled={disabled || readOnly}
                                    onClick={() => startProjectWork(project.id)}
                                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-2 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    <FolderIcon className={`size-4 shrink-0 ${active ? 'text-primary' : ''}`} />
                                    <span className="truncate">{project.name}</span>
                                </button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    disabled={disabled || readOnly}
                                    aria-label={p('NewWork', { name: project.name })}
                                    title={p('NewWork', { name: project.name })}
                                    onClick={() => startProjectWork(project.id)}
                                >
                                    <Plus className="size-4" />
                                </Button>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button variant="ghost" size="icon-sm" aria-label={p('Actions', { name: project.name })} disabled={disabled || readOnly}>
                                            <MoreHorizontal className="size-4" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                        <DropdownMenuItem onSelect={() => projectAction({ action: 'edit', project })}>{p('Edit')}</DropdownMenuItem>
                                        <DropdownMenuItem variant="destructive" disabled={running} onSelect={() => projectAction({ action: 'delete', project })}>
                                            {p('Delete')}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                            {expanded && (
                                <div className="ml-3 border-l pl-1">
                                    {rows.length ? rows.map(renderWork) : <p className="px-3 py-2 text-xs text-muted-foreground">{p('Empty')}</p>}
                                </div>
                            )}
                        </section>
                    );
                })}
                {ungrouped.length > 0 && <h3 className="mt-3 mb-1 border-t px-2 pt-4 text-xs font-medium text-muted-foreground">{p('Ungrouped')}</h3>}
                {loading ? (
                    <DelayedLoader variant="skeleton" className="p-3" label={t('Loading')} />
                ) : !groups.length && !ungrouped.length ? (
                    <p className="p-3 text-sm text-muted-foreground">{t(query ? 'NoMatches' : 'Empty')}</p>
                ) : null}
                {ungrouped.map(renderWork)}
            </div>
        </>
    );
    return (
        <>
            <aside aria-label={t('Heading')} className={hidden ? 'hidden' : 'hidden h-full w-72 shrink-0 flex-col border-r md:flex'}>
                {content}
            </aside>
            <div className={hidden ? 'hidden' : 'border-b p-2 md:hidden'}>
                <Popover open={mobileOpen && !hidden} onOpenChange={setMobileOpen}>
                    <PopoverTrigger asChild>
                        <Button variant="ghost">{t('Heading')}</Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="flex max-h-[70dvh] w-[min(22rem,calc(100vw-2rem))] flex-col p-0">
                        {content}
                    </PopoverContent>
                </Popover>
            </div>
        </>
    );
}
