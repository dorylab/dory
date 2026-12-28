'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import {
    PromptInputButton,
    PromptInputCommand,
    PromptInputCommandEmpty,
    PromptInputCommandGroup,
    PromptInputCommandInput,
    PromptInputCommandItem,
    PromptInputCommandList,
    PromptInputTools,
} from '@/components/ai-elements/prompt-input';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import type { ConnectionType } from '@dory/shared/types/connections';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkProject } from '@dory/shared/types/work-project';
import { useQueries } from '@tanstack/react-query';
import { Brain, Check, ChevronDown, ChevronRight, Database, Layers, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { executeActionClient } from '@/lib/actions/client';
import { getSidebarConfig } from '@/app/(app)/[organization]/components/sql-console-sidebar/sidebar-config';
import { isHiddenDatabase, normalizeOption } from '@/app/(app)/[organization]/components/sql-console-sidebar/utils';

export type AgentConnection = { id: string; name: string; defaultDatabase?: string | null } & (
    | { studio?: false; type: ConnectionType }
    | { studio: true; type: import('@dory/drivers/studio').StudioDriver }
);
export type AgentKnowledge = { id: string; name: string; connectionIds: string[] };

export function useAgentDatabases(organization: string, connections: AgentConnection[], scope: AnalysisScope, project?: WorkProject) {
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [browseAll, setBrowseAll] = useState(false);
    const automatic = scope.connectionMode === 'auto' || (!scope.connectionMode && !scope.connectionIds.length);
    const selectedIds = automatic ? [] : scope.connectionIds;
    const queries = useQueries({
        queries: connections.map(connection => ({
            queryKey: ['data-agent-databases', organization, connection.id],
            enabled:
                !connection.studio &&
                (browseAll || expandedId === connection.id || (selectedIds.includes(connection.id) && getAnalysisDatabases(scope, connection.id) !== undefined)),
            queryFn: async ({ signal }: { signal: AbortSignal }) => {
                if (connection.studio) return [];
                const result = await executeActionClient<{ databases: Array<{ value?: string; label?: string; name?: string }> }>(
                    'schema.listDatabases',
                    { connectionId: connection.id },
                    { currentConnectionId: connection.id, signal },
                );
                const config = getSidebarConfig(connection.type);
                return [
                    ...new Map(
                        (result.databases ?? [])
                            .map(normalizeOption)
                            .filter(option => option !== null)
                            .filter(option => !isHiddenDatabase(option.value, config))
                            .map(option => [option.value, option]),
                    ).values(),
                ];
            },
            staleTime: 5 * 60_000,
            retry: false,
        })),
    });
    const groups = connections.map((connection, index) => {
        const query = queries[index];
        const allowed = project?.databasesByConnection[connection.id];
        const databases = (query.data ?? []).filter(database => !allowed || allowed.includes(database.value));
        const values = getAnalysisDatabases(scope, connection.id);
        const selected = selectedIds.includes(connection.id);
        const valid = !selected || values === undefined || (values.length > 0 && query.isSuccess && values.every(value => databases.some(database => database.value === value)));
        return { connection, databases, values, selected, query, valid, allowed };
    });
    return {
        groups,
        expandedId,
        setExpandedId,
        setBrowseAll,
        checking: groups.some(group => group.selected && group.values !== undefined && group.query.isPending),
        ready:
            automatic ||
            scope.connectionMode === 'none' ||
            (selectedIds.length > 0 && selectedIds.length <= 12 && selectedIds.every(id => groups.some(group => group.connection.id === id && group.valid))),
        // Preserve unavailable selections until the user explicitly removes them.
        scope,
    };
}

export function AgentScopePicker({
    connections,
    models,
    scope,
    selection = scope,
    project,
    editingProject = false,
    databases,
    disabled,
    onChange,
}: {
    connections: AgentConnection[];
    models: AgentKnowledge[];
    scope: AnalysisScope;
    /** In a project, scope is resolved while selection preserves inherited settings. */
    selection?: AnalysisScope;
    project?: WorkProject;
    editingProject?: boolean;
    databases: ReturnType<typeof useAgentDatabases>;
    disabled: boolean;
    onChange: (scope: AnalysisScope) => void;
}) {
    const t = useTranslations('WorkDocuments.ScopePicker');
    const p = useTranslations('WorkDocuments.Projects');
    const [open, setOpen] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const multiple = Boolean(project || editingProject);
    const automatic = scope.connectionMode === 'auto' || (!scope.connectionMode && !scope.connectionIds.length);
    const selectedIds = automatic ? [] : scope.connectionIds;
    const selectedDatabases = selectedIds.flatMap(id => getAnalysisDatabases(scope, id) ?? []);
    const automaticSources = selectedIds.filter(id => getAnalysisDatabases(scope, id) === undefined);
    const selectionLabel = selectedDatabases.length === 1 ? selectedDatabases[0] : t('DatabaseCount', { count: selectedDatabases.length });
    const autoLabel = t('AutoSourceCount', { count: automaticSources.length });
    const singleStudio = selectedIds.length === 1 ? connections.find(c => c.studio && c.id === selectedIds[0]) : undefined;
    const sourceLabel = singleStudio
        ? singleStudio.name
        : selectedIds.length > 1 && (project || selectedIds.every(id => connections.some(c => c.studio && c.id === id)))
          ? t('SourceCount', { count: selectedIds.length })
          : automatic
            ? t('Auto')
            : [selectedDatabases.length ? selectionLabel : null, automaticSources.length ? autoLabel : null].filter(Boolean).join(' · ') || p('NoSources');
    const knowledgeIds = multiple ? (scope.knowledgeModelIds ?? []) : scope.knowledgeModelId ? [scope.knowledgeModelId] : [];
    const missingModels = knowledgeIds.filter(id => !models.some(model => model.id === id));
    const knowledgeLabel =
        scope.knowledgeMode === 'none'
            ? t('NoKnowledge')
            : knowledgeIds.length > 1
              ? p('KnowledgeCount', { count: knowledgeIds.length })
              : (models.find(model => model.id === knowledgeIds[0])?.name ?? (multiple ? p('MissingKnowledge') : t('Auto')));
    const changeKnowledge = (ids: string[]) => {
        if (multiple) {
            onChange({ ...selection, knowledgeMode: ids.length ? 'manual' : 'none', knowledgeModelId: ids.length === 1 ? ids[0] : null, knowledgeModelIds: ids });
        } else {
            onChange({ ...selection, knowledgeMode: ids.length ? 'manual' : 'none', knowledgeModelId: ids[0] ?? null, knowledgeModelIds: undefined });
            setOpen(null);
        }
    };
    const changeSource = (connectionId: string, values: string[] | undefined) => {
        if (disabled) return;
        const ids = values?.length === 0 ? selectedIds.filter(id => id !== connectionId) : [...new Set([...selectedIds, connectionId])];
        if (ids.length > 12) return;
        const selections: Record<string, string[]> = {};
        for (const id of ids) {
            const value = id === connectionId ? values : getAnalysisDatabases(scope, id);
            if (value !== undefined) selections[id] = value;
        }
        onChange({ ...selection, connectionMode: ids.length ? 'manual' : multiple ? 'none' : 'auto', connectionIds: ids, databasesByConnection: selections });
    };
    const query = search.trim().toLocaleLowerCase();
    const matches = (value: string) => value.toLocaleLowerCase().includes(query);
    const unavailableIds = selectedIds.filter(id => !connections.some(connection => connection.id === id));
    const visibleUnavailableIds = unavailableIds.filter(id => matches(id) || matches(t('UnavailableSource', { id })));
    const visibleGroups = databases.groups.flatMap(group => {
        const sourceMatches = matches(group.connection.name) || (group.connection.studio && matches(group.connection.type));
        const saved = group.selected ? (group.values ?? []) : [];
        const missing = saved.filter(value => !group.databases.some(database => database.value === value));
        const items = [...group.databases, ...missing.map(value => ({ value, label: value }))];
        const visible = sourceMatches ? items : items.filter(item => matches(item.label) || matches(item.value));
        return sourceMatches || visible.length ? [{ ...group, saved, visible }] : [];
    });
    const searchingDatabases = Boolean(query) && databases.groups.some(group => group.query.isFetching);
    const triggerClass = editingProject ? 'h-9 max-w-full gap-2 border px-3 text-sm' : 'h-8 max-w-full gap-2 px-2 text-xs text-muted-foreground hover:text-foreground';
    return (
        <PromptInputTools className="min-w-0 flex-wrap" aria-label={t('Label')} data-testid="agent-scope-picker">
            <Popover open={!disabled && open === 'knowledge'} onOpenChange={value => setOpen(value ? 'knowledge' : null)}>
                <PopoverTrigger asChild>
                    <PromptInputButton
                        className={triggerClass}
                        disabled={disabled}
                        aria-label={t('Knowledge')}
                        title={project ? knowledgeIds.map(id => models.find(model => model.id === id)?.name ?? p('MissingKnowledge')).join(', ') || knowledgeLabel : knowledgeLabel}
                    >
                        <Brain className="size-4 shrink-0" />
                        <span className="max-w-40 truncate">{editingProject ? t('Knowledge') : knowledgeLabel}</span>
                        <ChevronDown className="size-3 shrink-0" />
                    </PromptInputButton>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-0">
                    <PromptInputCommand>
                        <PromptInputCommandInput placeholder={t('SearchKnowledge')} />
                        <PromptInputCommandList>
                            <PromptInputCommandEmpty>{t('NoResults')}</PromptInputCommandEmpty>
                            {!editingProject && (
                                <PromptInputCommandGroup>
                                    <PromptInputCommandItem
                                        aria-checked={selection.knowledgeMode === 'auto'}
                                        onSelect={() => {
                                            onChange({ ...selection, knowledgeMode: 'auto', knowledgeModelId: null, knowledgeModelIds: undefined });
                                            setOpen(null);
                                        }}
                                    >
                                        {project ? p('Inherit') : t('Auto')}
                                        {selection.knowledgeMode === 'auto' ? <Check className="ml-auto size-4" /> : null}
                                    </PromptInputCommandItem>
                                    <PromptInputCommandItem
                                        aria-checked={selection.knowledgeMode === 'none'}
                                        onSelect={() => {
                                            changeKnowledge([]);
                                            setOpen(null);
                                        }}
                                    >
                                        {t('NoKnowledge')}
                                        {selection.knowledgeMode === 'none' ? <Check className="ml-auto size-4" /> : null}
                                    </PromptInputCommandItem>
                                </PromptInputCommandGroup>
                            )}
                            <PromptInputCommandGroup>
                                {models.map(model => (
                                    <PromptInputCommandItem
                                        key={model.id}
                                        aria-checked={knowledgeIds.includes(model.id)}
                                        value={model.id}
                                        keywords={[model.name]}
                                        onSelect={() => {
                                            changeKnowledge(
                                                !multiple ? [model.id] : knowledgeIds.includes(model.id) ? knowledgeIds.filter(id => id !== model.id) : [...knowledgeIds, model.id],
                                            );
                                        }}
                                    >
                                        <span className="min-w-0 flex-1 truncate">{model.name}</span>
                                        {knowledgeIds.includes(model.id) ? <Check className="size-4" /> : null}
                                    </PromptInputCommandItem>
                                ))}
                                {multiple &&
                                    missingModels.map(id => (
                                        <PromptInputCommandItem key={id} value={id} onSelect={() => changeKnowledge(knowledgeIds.filter(item => item !== id))}>
                                            {p('RemoveKnowledge', { id })}
                                        </PromptInputCommandItem>
                                    ))}
                            </PromptInputCommandGroup>
                        </PromptInputCommandList>
                    </PromptInputCommand>
                </PopoverContent>
            </Popover>
            <Popover
                open={!disabled && open === 'sources'}
                onOpenChange={value => {
                    setOpen(value ? 'sources' : null);
                    if (!value) {
                        setSearch('');
                        databases.setBrowseAll(false);
                        databases.setExpandedId(null);
                    }
                }}
            >
                <PopoverTrigger asChild>
                    <PromptInputButton
                        className={triggerClass}
                        disabled={disabled}
                        aria-label={t('Sources')}
                        title={
                            project
                                ? selectedIds
                                      .map(id =>
                                          [
                                              connections.find(connection => connection.id === id)?.name ?? t('UnavailableSource', { id }),
                                              getAnalysisDatabases(scope, id)?.join(', '),
                                          ]
                                              .filter(Boolean)
                                              .join(' · '),
                                      )
                                      .join('\n') || sourceLabel
                                : sourceLabel
                        }
                    >
                        <Layers className="size-4 shrink-0" />
                        <span className="max-w-60 truncate">{editingProject ? t('Sources') : sourceLabel}</span>
                        <ChevronDown className="size-3 shrink-0" />
                    </PromptInputButton>
                </PopoverTrigger>
                <PopoverContent align="start" side="top" aria-label={t('Sources')} className="w-88 max-w-[calc(100vw-2rem)] overflow-hidden p-0">
                    <PromptInputCommand shouldFilter={false}>
                        <PromptInputCommandInput
                            placeholder={t('SearchSourcesAndDatabases')}
                            value={search}
                            onValueChange={value => {
                                setSearch(value);
                                databases.setBrowseAll(Boolean(value.trim()));
                            }}
                        />
                        <PromptInputCommandList
                            className="max-h-[min(24rem,50vh)] p-1"
                            aria-label={t('Sources')}
                            onKeyDown={event => {
                                if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) event.stopPropagation();
                            }}
                        >
                            {!editingProject && (
                                <PromptInputCommandGroup className="border-b px-1 pt-0">
                                    <PromptInputCommandItem
                                        value="global-auto"
                                        aria-label={project ? p('Inherit') : t('Auto')}
                                        aria-checked={selection.connectionMode === 'auto'}
                                        onSelect={() => {
                                            onChange({ ...selection, connectionMode: 'auto', connectionIds: [], databasesByConnection: {} });
                                        }}
                                    >
                                        <Sparkles className="size-4 shrink-0" />
                                        <span className="flex-1">{project ? p('Inherit') : t('Auto')}</span>
                                        {selection.connectionMode === 'auto' && <Check aria-hidden className="size-4 text-foreground" />}
                                    </PromptInputCommandItem>
                                    {project && (
                                        <PromptInputCommandItem
                                            value="no-sources"
                                            aria-label={p('NoSources')}
                                            aria-checked={selection.connectionMode === 'none'}
                                            onSelect={() => onChange({ ...selection, connectionMode: 'none', connectionIds: [], databasesByConnection: {} })}
                                        >
                                            <span className="flex-1">{p('NoSources')}</span>
                                            {selection.connectionMode === 'none' && <Check aria-hidden className="size-4 text-foreground" />}
                                        </PromptInputCommandItem>
                                    )}
                                </PromptInputCommandGroup>
                            )}
                            {visibleGroups.map(({ connection, databases: items, values, selected, query: result, valid, saved, visible, allowed }) => {
                                const expanded = databases.expandedId === connection.id;
                                const automaticDatabases = selected && values === undefined;
                                const allAllowed = allowed ? selected && allowed.every(database => saved.includes(database)) : automaticDatabases;
                                const atLimit = !selected && selectedIds.length >= 12;
                                const allSelected = items.length > 0 && items.every(item => saved.includes(item.value));
                                return (
                                    <PromptInputCommandGroup key={connection.id} className="px-1 py-0" aria-label={connection.name}>
                                        <div className="flex items-center gap-0.5">
                                            <PromptInputCommandItem
                                                value={JSON.stringify([connection.id, 'auto'])}
                                                aria-label={connection.studio ? connection.name : `${connection.name}: ${allowed ? p('ProjectDatabases') : t('AutoDatabases')}`}
                                                aria-checked={allAllowed}
                                                className="min-w-0 flex-1"
                                                disabled={disabled || atLimit}
                                                onSelect={() => changeSource(connection.id, allAllowed ? [] : allowed)}
                                            >
                                                <Layers className="size-4 shrink-0" />
                                                <span className="min-w-0 flex-1 truncate" title={connection.name}>
                                                    {connection.name}
                                                </span>
                                                {connection.studio && <span className="shrink-0 text-xs text-muted-foreground">{connection.type}</span>}
                                                {automaticDatabases && (
                                                    <>
                                                        {!connection.studio && <span className="shrink-0 text-xs text-muted-foreground">{t('AutoDatabases')}</span>}
                                                        <Check aria-hidden className="size-4 text-foreground" />
                                                    </>
                                                )}
                                                {selected && values !== undefined && (
                                                    <span className={`shrink-0 text-xs ${!valid && !result.isPending ? 'text-destructive' : 'text-muted-foreground'}`}>
                                                        {t('DatabaseCount', { count: saved.length })}
                                                    </span>
                                                )}
                                                {allowed && allAllowed && <Check aria-hidden className="size-4" />}
                                            </PromptInputCommandItem>
                                            {!query && !connection.studio && (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    className="text-muted-foreground"
                                                    aria-label={`${connection.name}: ${t('Databases')}`}
                                                    aria-expanded={expanded}
                                                    onClick={() => databases.setExpandedId(expanded ? null : connection.id)}
                                                >
                                                    <ChevronRight className={`size-4 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                                                </Button>
                                            )}
                                        </div>
                                        {!connection.studio && (expanded || query) && (
                                            <div className="ml-4 border-l pl-1">
                                                {result.isSuccess && items.length > 1 && (
                                                    <div className="flex justify-end px-1">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="xs"
                                                            className="text-muted-foreground"
                                                            aria-label={`${connection.name}: ${t(allSelected ? 'Clear' : 'SelectAll')}`}
                                                            disabled={disabled || atLimit}
                                                            onClick={() => changeSource(connection.id, allSelected ? [] : items.map(item => item.value))}
                                                        >
                                                            {t(allSelected ? 'Clear' : 'SelectAll')}
                                                        </Button>
                                                    </div>
                                                )}
                                                {result.isPending && <DelayedLoader className="px-2 py-1.5" label={t('Loading')} />}
                                                {result.isError && (
                                                    <div role="alert" className="flex items-center justify-between gap-2 px-2 py-0.5 text-xs text-destructive">
                                                        <span>{t('LoadFailed')}</span>
                                                        <Button type="button" variant="ghost" size="xs" disabled={result.isFetching} onClick={() => void result.refetch()}>
                                                            {t('Retry')}
                                                        </Button>
                                                    </div>
                                                )}
                                                {result.isSuccess && !valid && (
                                                    <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
                                                        {t('Unavailable')}
                                                    </p>
                                                )}
                                                {result.isSuccess && valid && !items.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('NoDatabases')}</p>}
                                                {visible.map(database => {
                                                    const checked = saved.includes(database.value);
                                                    return (
                                                        <PromptInputCommandItem
                                                            key={database.value}
                                                            value={JSON.stringify([connection.id, 'database', database.value])}
                                                            aria-label={`${connection.name}: ${database.label}`}
                                                            aria-checked={checked}
                                                            disabled={disabled || atLimit || (!checked && !result.isSuccess)}
                                                            onSelect={() =>
                                                                changeSource(connection.id, checked ? saved.filter(value => value !== database.value) : [...saved, database.value])
                                                            }
                                                        >
                                                            <Database className="size-4 shrink-0" />
                                                            <span className="min-w-0 flex-1 truncate" title={database.label}>
                                                                {database.label}
                                                            </span>
                                                            {checked && <Check aria-hidden className="size-4 text-foreground" />}
                                                        </PromptInputCommandItem>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </PromptInputCommandGroup>
                                );
                            })}
                            {visibleUnavailableIds.map(id => (
                                <PromptInputCommandGroup key={id} heading={t('UnavailableSource', { id })}>
                                    <PromptInputCommandItem value={JSON.stringify([id, 'remove'])} onSelect={() => changeSource(id, [])}>
                                        {t('RemoveUnavailable')}
                                        <Check aria-hidden className="ml-auto size-4 text-foreground" />
                                    </PromptInputCommandItem>
                                </PromptInputCommandGroup>
                            ))}
                            {query && !visibleGroups.length && !visibleUnavailableIds.length && (
                                <p role="status" className="px-2 py-3 text-center text-xs text-muted-foreground">
                                    {searchingDatabases ? <DelayedLoader /> : t('NoResults')}
                                </p>
                            )}
                        </PromptInputCommandList>
                    </PromptInputCommand>
                    {selectedIds.length >= 12 && <p className="border-t px-3 py-2 text-xs text-muted-foreground">{t('SourceLimit')}</p>}
                </PopoverContent>
            </Popover>
            {!multiple && !databases.ready && scope.connectionIds.length > 0 ? (
                <span role="status" className="px-2 text-xs text-muted-foreground">
                    {t('CheckDatabases')}
                </span>
            ) : null}
        </PromptInputTools>
    );
}
