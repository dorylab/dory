'use client';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import { useReportListLink } from './report-navigation';
import { ReportVersionRemoved } from './report-version-removed';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSerializer, useQueryStates, parseAsString } from 'nuqs';
import type { SqlHandoffPreview } from '@dory/shared/types/sql-handoff';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { useHandoffError } from './sql-handoff';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { reportHandoffChoices } from '@/lib/work-documents/sql-handoff';
import { SqlRevision } from './sql-revision';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import type { ReportEvidenceReference } from '@dory/shared/types/report-workspace';
import type { ReportResultPointer, ReportUpdateContext, ReportUpdateItem, ReportSqlPreview, ReportSqlSelection, ReportSqlSuggestion } from '@dory/shared/types/report-updates';
import AgentWorkspaceClient from '@/app/(app)/[organization]/[connectionId]/sql-console/agent-workspace-client';
import SqlConsoleLayout from '@/app/(app)/[organization]/[connectionId]/sql-console/layout';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { AgentWorkspaceDrawer } from '@/components/agent-runs/agent-workspace-drawer';
import { executeActionClient } from '@/lib/actions/client';
import { normalizeSqlConsoleResultSnapshot } from '@/lib/client/sql-console-result-snapshot';
import { notifyReportDraftChanged } from './report-draft-bridge';
import { defaultSqlSelections, sameReportSql, updateReady } from '@/lib/work-documents/report-updates';
import { reportWorkspaceParsers, reportWorkspaceReturnPath } from '@/lib/work-documents/workspace-url';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { UpdateWorkspaceContext, type UpdatePanelControls } from './report-update-context';
import { useReportUpdateQueue } from './use-report-update-queue';

const returnToWork = createSerializer({ chat: parseAsString, project: parseAsString, handoff: parseAsString });
type Props = {
    organization: string;
    workId: string;
    connectionId: string;
    reference: ReportEvidenceReference;
    historical: boolean;
    section?: string;
    tabId?: string;
    defaultLayout?: number[];
};
type Preview = {
    source: ReportUpdateItem[];
    previews: ReportSqlPreview[];
    selections: ReportSqlSelection[];
    unavailable: string[];
    suggestions?: ReportSqlSuggestion[];
    accepted: ReportSqlSuggestion[];
};
const versionParams = { revision: reportWorkspaceParsers.revision, publication: reportWorkspaceParsers.publication, history: parseAsString };
export function ReportRunWorkspace(initialProps: Props) {
    const listLink = useReportListLink();
    const [version, setVersion] = useQueryStates(versionParams);
    const revision = version.revision ?? initialProps.reference.revision;
    const props = {
        ...initialProps,
        historical: version.history === '1' || Boolean(version.publication),
        reference: { ...initialProps.reference, revision, publicationId: version.publication ?? undefined },
    };
    const switchRevision = (revision: number) => {
        void setVersion({ revision, publication: null, history: null });
    };
    const t = useTranslations('ReportUpdates');
    const org = useOrganizationId();
    const beforeClose = useRef<() => Promise<boolean>>(async () => true);
    const context = useQuery({
        queryKey: ['report-updates', org, props.reference.documentId, props.workId, revision, props.historical],
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        staleTime: 0,
        gcTime: 0,
        queryFn: ({ signal }) =>
            executeActionClient<ReportUpdateContext>(
                'report.updates.get',
                { documentId: props.reference.documentId, workId: props.workId, revision, historical: props.historical },
                { organizationId: org, signal },
            ),
    });
    return (
        <AgentWorkspaceDrawer
            closeHref={listLink(reportWorkspaceReturnPath(props.organization, props.reference, props.historical))}
            preferBack={false}
            backLabel={t('Back')}
            title={t('Workspace')}
            onBeforeClose={() => beforeClose.current()}
        >
            {context.data && !context.isFetching ? (
                <Workspace key={props.reference.documentId + ':' + revision} {...props} data={context.data} switchRevision={switchRevision} org={org} beforeClose={beforeClose} />
            ) : context.error?.message === 'REPORT_VERSION_REMOVED' ? (
                <ReportVersionRemoved organization={props.organization} documentId={props.reference.documentId} />
            ) : context.error ? (
                <p className="p-4" role="alert">
                    {context.error.message}
                </p>
            ) : (
                <DelayedLoader variant="skeleton" className="p-4" />
            )}
        </AgentWorkspaceDrawer>
    );
}

function Workspace({
    data,
    org,
    beforeClose,
    switchRevision,
    ...props
}: Props & {
    data: ReportUpdateContext;
    org: string;
    switchRevision: (revision: number) => void;
    beforeClose: React.RefObject<() => Promise<boolean>>;
}) {
    const t = useTranslations('ReportUpdates');
    const reportT = useTranslations('WorkDocuments');
    const router = useRouter(),
        client = useQueryClient();
    const { reference, workId, organization } = props;
    const readOnly = props.historical || data.latestRevision !== reference.revision;
    const queue = useReportUpdateQueue(data, workId, org, readOnly);
    const { state, change, items } = queue;
    const [review, setReview] = useState<Preview>();
    const preview = review?.source === items ? review : undefined;
    const choices = preview?.selections.filter(choice => choice.insert || choice.visualIds.length) ?? [];
    const canApply =
        !!choices.length &&
        preview?.selections.every((choice, index) => {
            const row = preview.previews[index];
            return row.targets.every(
                target => !choice.visualIds.includes(target.id) || (!target.blocked && target.missing.every(column => !!choice.fieldMappings?.[target.id]?.[column])),
            );
        });
    const canSuggest = preview?.previews.some((row, index) => row.review.length && preview.selections[index].visualIds.length);
    const handoffT = useTranslations('SqlHandoff');
    const errorMessage = useHandoffError();
    const [checks, setChecks] = useState<Record<string, boolean>>({});
    const [sources, setSources] = useState<Record<string, string>>({});
    const options = items.flatMap(item => reportHandoffChoices(item, data.bindings, sources));
    const selected = options.flatMap(({ sourceArtifactId, result, executedSql }) =>
        sourceArtifactId && (checks[result.resultSetId] ?? options.length === 1) ? [{ sourceArtifactId, result, executedSql }] : [],
    );
    const handoff = useMutation({
        mutationFn: async () => {
            if (!(await beforeClose.current()) || state.current !== items) throw new Error('SQL_HANDOFF_STALE');
            return executeActionClient<SqlHandoffPreview>(
                'work.prepareSqlHandoff',
                {
                    source: 'report',
                    workId,
                    report: { documentId: reference.documentId, revision: reference.revision, componentId: reference.componentId },
                    items: selected,
                },
                { organizationId: org },
            );
        },
        onSuccess: preview => {
            if (state.current !== items) {
                queue.setError(handoffT('Stale'));
                return;
            }
            client.setQueryData(['sql-handoff', org, preview.chatId, preview.handoffId], preview);
            router.push(returnToWork('/' + encodeURIComponent(organization) + '/work', { chat: preview.chatId, project: preview.projectId, handoff: preview.handoffId }));
        },
    });
    const saveTabs = useRef<(() => Promise<void>) | null>(null);
    const tabs = useRef(new Map<string, { title: string; originalSql: string | null; sourceTabId: string; sourceArtifactId?: string }>());
    const initialized = useRef(false);
    const [restoredTabs, setRestoredTabs] = useState<Record<string, string>>({});
    const listLink = useReportListLink();
    const reportHref = listLink(reportWorkspaceReturnPath(organization, reference, props.historical));
    const reportTitle = data.document.title;
    const initial = data.bindings[reference.artifactId];
    const initialTarget = useMemo(() => {
        if (!initial) return undefined;
        const chartFor = (visualId?: string) => {
            const visual = data.document.content.visuals.find(v => v.id === visualId && v.type === 'chart');
            if (visual?.chartSpec) return visual.chartSpec;
            const chart = visual?.chart,
                y = chart?.yKey ?? chart?.yKeys?.[0]?.key;
            if (chart && y)
                return { version: 1 as const, chartType: chart.type === 'area' ? ('line' as const) : chart.type, xKey: chart.xKey, yKey: 'sum:' + y, groupKey: '__none__' };
        };
        return {
            ...initial,
            strictSql: Object.values(data.bindings).some(
                binding => binding.tabId === initial.tabId && binding.setIndex === initial.setIndex && binding.resultSetId !== initial.resultSetId,
            ),
            title: data.document.content.evidence.find(e => e.artifactId === reference.artifactId)?.title ?? t('Result'),
            chart: chartFor(reference.componentId),
        };
    }, [initial, data.bindings, data.document.content, reference.componentId, reference.artifactId, t]);
    const evidence = data.document.content.evidence;
    const referenceConnection = evidence.find(item => item.artifactId === reference.artifactId)?.connectionId;
    const evidenceConnections = evidence.flatMap(item => {
        const connection = data.bindings[item.artifactId]?.connectionId ?? item.connectionId;
        return connection ? [connection] : [];
    });
    const connectionId =
        initial?.connectionId ?? referenceConnection ?? (evidenceConnections.includes(props.connectionId) ? props.connectionId : (evidenceConnections[0] ?? props.connectionId));
    const sourceQueries = useMemo(() => {
        const seen = new Set<string>();
        return evidence.flatMap(({ artifactId, title }) => {
            const binding = data.bindings[artifactId];
            if (binding?.connectionId !== connectionId || !binding.sql.trim() || seen.has(binding.resultSetId)) return [];
            seen.add(binding.resultSetId);
            const visual = data.document.content.visuals.find(item => item.evidenceId === artifactId);
            return [{ ...binding, artifactId, title: visual?.title || title }];
        });
    }, [connectionId, data.bindings, data.document.content.visuals, evidence]);
    const reportSources = useMemo(() => {
        const byTab = new Map<string, { database: string | null; schema?: string | null }>();
        let fallback: { database: string | null; schema?: string | null } | undefined;
        for (const evidence of data.document.content.evidence) {
            const binding = data.bindings[evidence.artifactId];
            if ((binding?.connectionId ?? evidence.connectionId) !== connectionId) continue;
            const database = binding?.database ?? evidence.sourceDatabaseName ?? null;
            const source = { database, schema: evidence.sourceSchemaName };
            if (database && (!fallback || evidence.artifactId === reference.artifactId)) fallback = source;
            if (!binding || !database) continue;
            if (!byTab.has(binding.tabId) || evidence.artifactId === reference.artifactId) byTab.set(binding.tabId, source);
        }
        for (const item of data.items) {
            const source = byTab.get(item.sourceTabId);
            if (source && !byTab.has(item.tabId)) byTab.set(item.tabId, source);
        }
        for (const [tabId, originalTabId] of Object.entries(restoredTabs)) {
            const source = byTab.get(originalTabId);
            if (source) byTab.set(tabId, source);
        }
        return { byTab, fallback };
    }, [connectionId, data.bindings, data.document.content.evidence, data.items, reference.artifactId, restoredTabs]);
    useEffect(() => {
        beforeClose.current = async () => {
            if (queue.busy) return false;
            try {
                await queue.flush();
                if (!readOnly) {
                    await saveTabs.current?.();
                    notifyReportDraftChanged(reference.documentId);
                }
                return true;
            } catch (e) {
                queue.setError(String(e));
                return false;
            }
        };
        return () => {
            beforeClose.current = async () => true;
        };
    }, [queue, beforeClose, readOnly, reference.documentId]);
    const edit = useCallback(
        (tabId: string, sql: string) => {
            const prior = state.current.find(item => item.tabId === tabId);
            const tab = tabs.current.get(tabId);
            if (!tab) return;
            if (prior) {
                tab.originalSql = prior.originalSql;
                tab.sourceTabId = prior.sourceTabId;
                tab.sourceArtifactId = prior.sourceArtifactId;
            }
            if (sql === tab.originalSql || (tab.originalSql === null && !sql.trim())) {
                if (prior) change(state.current.filter(item => item !== prior));
                return;
            }
            if (prior?.sql === sql && prior.title === tab.title) return;
            const next: ReportUpdateItem = { ...tab, tabId, id: prior?.id ?? crypto.randomUUID(), sql, results: [] };
            change(prior ? state.current.map(item => (item === prior ? next : item)) : [...state.current, next]);
        },
        [state, change],
    );

    const onTabs = useCallback(
        (incoming: { tabId: string; title: string; sql: string }[]) => {
            for (const { tabId, title, sql } of incoming) {
                const prior = state.current.find(item => item.tabId === tabId);
                const known = tabs.current.get(tabId);
                if (known) {
                    known.title = title;
                    if (prior && prior.title !== title) change(state.current.map(item => (item === prior ? { ...item, title } : item)));
                } else {
                    const originalSql = prior ? prior.originalSql : initialized.current ? null : sql;
                    const original =
                        initialTarget?.strictSql && initialTarget.tabId === tabId && !sameReportSql(sql, initialTarget.sql)
                            ? Object.entries(data.bindings).find(([, binding]) => binding.tabId === tabId && sameReportSql(sql, binding.sql))?.[0]
                            : tabId === initialTarget?.tabId
                              ? reference.artifactId
                              : undefined;
                    tabs.current.set(tabId, {
                        title,
                        originalSql,
                        sourceTabId: prior?.sourceTabId ?? tabId,
                        sourceArtifactId: prior?.sourceArtifactId ?? original,
                    });
                    if (!prior && originalSql === null && sql.trim()) edit(tabId, sql);
                }
            }
            initialized.current = true;
        },
        [state, change, edit, initialTarget, data.bindings, reference.artifactId],
    );

    function restore(source: string, tabId: string, artifactId?: string) {
        setRestoredTabs(prev => (prev[tabId] === (prev[source] ?? source) ? prev : { ...prev, [tabId]: prev[source] ?? source }));
        const prior = state.current.find(item => item.tabId === source && !(initialTarget?.strictSql && initialTarget.tabId === source));
        const binding = artifactId ? data.bindings[artifactId] : initial?.tabId === source ? initial : Object.values(data.bindings).find(p => p.tabId === source);
        const known = tabs.current.get(tabId);
        tabs.current.set(tabId, {
            sourceTabId: prior?.sourceTabId ?? source,
            sourceArtifactId: prior?.sourceArtifactId ?? artifactId ?? (source === initial?.tabId ? reference.artifactId : undefined),
            originalSql: prior ? prior.originalSql : (binding?.sql ?? known?.originalSql ?? null),
            title: prior?.title ?? known?.title ?? initialTarget?.title ?? t('Result'),
        });
        if (prior) change([...state.current.filter(item => item.tabId !== source && item.tabId !== tabId), { ...prior, tabId, results: [], executedSql: undefined }]);
        else if (binding) {
            const temporary = state.current.find(item => item.tabId === tabId && item.originalSql === null && item.sql === binding.sql);
            if (temporary) change(state.current.filter(item => item !== temporary));
        }
    }

    async function submit(mode: 'preview' | 'suggest' | 'apply') {
        if (!items.some(updateReady) || (mode !== 'preview' && !canApply)) return;
        const response = await queue.submit(
            async () => {
                await saveTabs.current?.();
            },
            mode === 'preview' ? { mode } : mode === 'suggest' ? { mode, selections: choices } : { mode, selections: choices, accepted: preview?.accepted ?? [] },
        );
        if (!response) return;
        if (mode === 'preview') {
            const previews = response.previews ?? [];
            setReview({ source: items, previews, selections: defaultSqlSelections(previews), unavailable: response.unavailable ?? [], accepted: [] });
        } else if (mode === 'suggest' && preview) {
            setReview({ ...preview, suggestions: response.suggestions ?? [], accepted: [] });
        } else if (mode === 'apply') {
            setReview(undefined);
            await client.invalidateQueries({ queryKey: ['report-working-copy', org, reference.documentId], refetchType: 'none' });
            notifyReportDraftChanged(reference.documentId);
            router.push(reportHref);
        }
    }
    function choose(index: number, next: ReportSqlSelection) {
        if (!preview) return;
        const selections = preview.selections.map((item, i) => {
            if (index === i) return next;
            if (item.resultSetId === next.resultSetId && (next.visualIds.length || next.insert)) return { ...item, visualIds: [], insert: false };
            return item;
        });
        setReview({ ...preview, selections, suggestions: undefined, accepted: [] });
        queue.setError('');
    }
    const leaveToReport = (href: string) => async (event: { preventDefault: () => void }) => {
        event.preventDefault();
        if (await beforeClose.current()) router.push(href);
    };
    const panel = ({ navigate, copy }: UpdatePanelControls) => (
        <aside className="flex h-full min-h-0 flex-col bg-card" data-testid="report-updates">
            <header className="flex items-start justify-between gap-2 border-b p-3">
                <div className="min-w-0">
                    <h2 className="font-semibold">{t('Title')}</h2>
                    <Link className="text-sm underline-offset-2 hover:underline" href={reportHref} onNavigate={leaveToReport(reportHref)}>
                        {reportTitle}
                        {data.document.version && ` · v${data.document.version}`} ↗
                    </Link>
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t('More')} />}>
                        <MoreHorizontal />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <DropdownMenuItem onClick={() => void copy().catch(e => queue.setError(e.message))}>{t('External')}</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </header>
            <div className="min-h-0 flex-1 overflow-auto p-3 space-y-3">
                {readOnly && (
                    <div className="text-sm">
                        {t('Historical')}{' '}
                        <Button variant="link" onClick={() => switchRevision(data.latestRevision)}>
                            {t('Latest')}
                        </Button>
                    </div>
                )}
                {!preview && !!queue.conflicts.length && (
                    <div className="space-y-2 border-b pb-3 text-sm">
                        <p role="alert">{reportT('Conflict')}</p>
                        {queue.conflicts.map(item => (
                            <SmartCodeBlock key={item.tabId} label={item.title} type="sql" value={item.sql} toolbar maxHeightClassName="max-h-32" />
                        ))}
                    </div>
                )}
                {!items.length && !queue.conflicts.length && <p className="text-sm text-muted-foreground">{t('Empty')}</p>}
                {preview && (
                    <div data-testid="report-sql-preview" className="space-y-4 text-sm">
                        <p className="text-xs text-muted-foreground">{t('Scope')}</p>
                        {preview.unavailable.map((title, index) => (
                            <p role="alert" key={index} className="text-destructive">
                                {t('Unavailable', { title })}
                            </p>
                        ))}
                        {preview.previews.map((row, index) => {
                            const choice = preview.selections[index];
                            return (
                                <fieldset key={index} className="space-y-2 border-b pb-3" disabled={queue.busy}>
                                    <legend className="break-words font-medium">
                                        {row.title} · {t('Ran', { n: row.rowCount })}
                                    </legend>
                                    {!!row.added.length && <p className="break-words text-xs text-muted-foreground">{t('Added', { fields: row.added.join(', ') })}</p>}
                                    {!!row.removed.length && <p className="break-words text-xs text-muted-foreground">{t('Removed', { fields: row.removed.join(', ') })}</p>}
                                    {row.ambiguous && <p className="text-xs">{t('Ambiguous')}</p>}
                                    {row.targets.map(target => {
                                        const checked = choice.visualIds.includes(target.id);
                                        return (
                                            <div key={target.id} className="grid gap-1">
                                                <label className="flex items-center gap-2">
                                                    <Checkbox
                                                        checked={checked}
                                                        onCheckedChange={value =>
                                                            choose(index, {
                                                                ...choice,
                                                                visualIds: value === true ? [...choice.visualIds, target.id] : choice.visualIds.filter(id => id !== target.id),
                                                            })
                                                        }
                                                    />
                                                    <span className="break-words">
                                                        {target.title}
                                                        {target.occurrences > 1 && ' · ' + t('Occurrences', { n: target.occurrences })}
                                                    </span>
                                                </label>
                                                {checked && target.blocked && <span className="text-xs text-destructive">{t('Incompatible', { reason: target.blocked })}</span>}
                                                {checked && !!target.dependencies.length && (
                                                    <span className="text-xs text-muted-foreground">{t('Follows', { titles: target.dependencies.join(', ') })}</span>
                                                )}
                                                {checked &&
                                                    target.missing.map(field => (
                                                        <Select
                                                            key={field}
                                                            value={choice.fieldMappings?.[target.id]?.[field] ?? ''}
                                                            onValueChange={value =>
                                                                value !== null &&
                                                                choose(index, {
                                                                    ...choice,
                                                                    fieldMappings: {
                                                                        ...choice.fieldMappings,
                                                                        [target.id]: { ...choice.fieldMappings?.[target.id], [field]: value },
                                                                    },
                                                                })
                                                            }
                                                        >
                                                            <SelectTrigger className="w-full" aria-label={t('Map', { field })}>
                                                                <SelectValue placeholder={t('Map', { field })} />
                                                            </SelectTrigger>
                                                            <SelectContent>
                                                                {row.columns.filter(Boolean).map(column => (
                                                                    <SelectItem key={column} value={column}>
                                                                        {column}
                                                                    </SelectItem>
                                                                ))}
                                                            </SelectContent>
                                                        </Select>
                                                    ))}
                                            </div>
                                        );
                                    })}
                                    {!row.targets.length && (
                                        <label className="flex items-center gap-2">
                                            <Checkbox checked={choice.insert === true} onCheckedChange={value => choose(index, { ...choice, insert: value === true })} />
                                            {t('Append')}
                                        </label>
                                    )}
                                    {!!choice.visualIds.length && !!row.review.length && (
                                        <div className="space-y-1 text-xs text-muted-foreground">
                                            <p>{t('Review')}</p>
                                            {row.review.map((text, i) => (
                                                <p key={i} className="line-clamp-2 break-words">
                                                    {text}
                                                </p>
                                            ))}
                                        </div>
                                    )}
                                </fieldset>
                            );
                        })}
                        {canSuggest && (
                            <Button variant="outline" size="sm" disabled={!canApply || queue.busy} onClick={() => void submit('suggest')}>
                                {t('Suggest')}
                            </Button>
                        )}
                        {preview.suggestions?.length === 0 && <p className="text-xs text-muted-foreground">{t('NoSuggestions')}</p>}
                        {preview.suggestions?.map(edit => (
                            <label key={edit.blockId} className="grid gap-2 text-sm">
                                <span className="flex items-center gap-2 font-medium">
                                    <Checkbox
                                        checked={preview.accepted.includes(edit)}
                                        disabled={queue.busy}
                                        onCheckedChange={value =>
                                            setReview({ ...preview, accepted: value === true ? [...preview.accepted, edit] : preview.accepted.filter(item => item !== edit) })
                                        }
                                    />
                                    {t('Accept')}
                                </span>
                                <del className="whitespace-pre-wrap break-words text-muted-foreground">{edit.before}</del>
                                <ins className="whitespace-pre-wrap break-words no-underline">{edit.text}</ins>
                            </label>
                        ))}
                    </div>
                )}
                {!preview &&
                    items.map(item => (
                        <section key={item.id} className="space-y-2 border-b pb-3 text-sm">
                            <button className="break-all text-left font-medium hover:underline" onClick={() => navigate({ ...item, result: item.results[0] })}>
                                {item.title}
                            </button>
                            <p className="text-muted-foreground">
                                {item.originalSql === null && t('NewTab') + ' · '}
                                {updateReady(item) ? t('Ran', { n: item.results.reduce((total, result) => total + result.rowCount, 0) }) : t('Pending')}
                            </p>
                            <SqlRevision before={item.originalSql ?? ''} after={item.sql} />
                            {!readOnly &&
                                options
                                    .filter(option => option.result.tabId === item.tabId)
                                    .map(({ result, sourceArtifactId, candidates }) => (
                                        <div key={result.resultSetId} className="grid min-w-0 gap-2">
                                            <label className="flex min-w-0 items-start gap-2 text-xs">
                                                <Checkbox
                                                    checked={selected.some(option => option.result.resultSetId === result.resultSetId)}
                                                    disabled={!sourceArtifactId || handoff.isPending}
                                                    onCheckedChange={value => setChecks(previous => ({ ...previous, [result.resultSetId]: value === true }))}
                                                />
                                                <span className="min-w-0">
                                                    {handoffT('Result', { index: result.setIndex + 1, count: result.rowCount })}
                                                    <span className="mt-1 block break-words text-muted-foreground">
                                                        {data.document.content.evidence.find(e => e.artifactId === sourceArtifactId)?.title}
                                                    </span>
                                                </span>
                                            </label>
                                            <SmartCodeBlock type="sql" value={result.sql} maxHeightClassName="max-h-24" />
                                            {candidates.length > 1 && (
                                                <>
                                                    <Select
                                                        disabled={handoff.isPending}
                                                        value={sourceArtifactId ?? ''}
                                                        onValueChange={value => value !== null && setSources(previous => ({ ...previous, [result.resultSetId]: value }))}
                                                    >
                                                        <SelectTrigger className="w-full" aria-label={handoffT('ChooseOriginal')}>
                                                            <SelectValue placeholder={handoffT('ChooseOriginal')} />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            {candidates.map(([id, source]) => (
                                                                <SelectItem key={id} value={id}>
                                                                    {data.document.content.evidence.find(e => e.artifactId === id)?.title} ·{' '}
                                                                    {handoffT('Result', { index: source.setIndex + 1, count: source.rowCount })}
                                                                </SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                    {sourceArtifactId && <SqlRevision before={data.bindings[sourceArtifactId].sql} after={result.sql} />}
                                                </>
                                            )}
                                        </div>
                                    ))}
                            {!readOnly && !!item.results.length && !options.some(option => option.result.tabId === item.tabId) && (
                                <p className="text-xs text-muted-foreground">{handoffT('Unmatched')}</p>
                            )}
                        </section>
                    ))}
            </div>
            <footer className="shrink-0 space-y-2 border-t p-3">
                {queue.needsSetup && <AiSetupNotice canManage={queue.canManage} consentRequired={queue.consentRequired} />}
                {queue.error && (
                    <div role="alert" className="text-sm text-destructive">
                        {queue.error}{' '}
                        <Button
                            size="sm"
                            variant="link"
                            onClick={async () => {
                                try {
                                    const detail = await workRequest<{ document: { revision: number } }>('/api/work-documents/' + encodeURIComponent(data.document.id));
                                    if (detail.document.revision !== reference.revision) {
                                        switchRevision(detail.document.revision);
                                    } else {
                                        await client.invalidateQueries({ queryKey: ['report-updates', org, data.document.id, workId, reference.revision] });
                                    }
                                } catch (e) {
                                    queue.setError(String(e));
                                }
                            }}
                        >
                            {t('Latest')}
                        </Button>
                    </div>
                )}
                {!preview && !readOnly && items.length > 0 && (
                    <>
                        {handoff.error && (
                            <p role="alert" className="text-xs text-destructive">
                                {errorMessage(handoff.error)}
                            </p>
                        )}
                        <Button variant="outline" className="w-full" disabled={!selected.length || handoff.isPending || queue.busy} onClick={() => handoff.mutate()}>
                            {handoff.isPending ? handoffT('Checking') : handoffT('Return')}
                        </Button>
                    </>
                )}
                {preview ? (
                    <div className="flex items-center gap-2">
                        <Button
                            variant="outline"
                            disabled={queue.busy}
                            onClick={() => {
                                setReview(undefined);
                                queue.setError('');
                            }}
                        >
                            {t('BackToChanges')}
                        </Button>
                        <Button className="flex-1" disabled={!canApply || queue.busy || readOnly} onClick={() => void submit('apply')}>
                            {t('Apply')}
                        </Button>
                    </div>
                ) : (
                    <Button className="w-full" disabled={!items.some(updateReady) || readOnly || queue.busy || handoff.isPending} onClick={() => void submit('preview')}>
                        {queue.busy ? t('Updating') : t('Preview')}
                    </Button>
                )}
            </footer>
        </aside>
    );
    return (
        <UpdateWorkspaceContext
            value={{
                workId,
                sourceQueries,
                saveTabs,
                onRestoreTab: restore,
                onTabs,
                renderPanel: panel,
                onEdit: edit,
                onRunStart: tabId => {
                    change(state.current.map(item => (item.tabId === tabId ? { ...item, results: [], executedSql: undefined } : item)));
                },
                onExecution: (payload, sql, executedSql = sql) => {
                    const snapshot = normalizeSqlConsoleResultSnapshot(payload);
                    const { tabId, connectionId } = payload.session;
                    if (!snapshot || !tabId || !connectionId || snapshot.session.status !== 'success') return;
                    const results: ReportResultPointer[] = snapshot.resultSets.flatMap(set =>
                        set.resultSetId && set.status === 'success' && set.dataAvailability === 'full' && !set.limited
                            ? [
                                  {
                                      tabId,
                                      connectionId,
                                      sessionId: snapshot.session.sessionId,
                                      setIndex: set.setIndex,
                                      resultSetId: set.resultSetId,
                                      sql: set.sqlText ?? '',
                                      rowCount: set.rowCount ?? 0,
                                      database: set.sourceDatabaseName ?? payload.session.database ?? null,
                                  },
                              ]
                            : [],
                    );
                    if (!results.length || results.length !== snapshot.session.resultSetCount) return;
                    change(state.current.map(item => (item.tabId === tabId && item.sql === sql ? { ...item, executedSql, results, needsReview: false } : item)));
                },
            }}
        >
            <div className="h-full min-h-0" inert={queue.busy}>
                <SqlConsoleLayout>
                    <AgentWorkspaceClient
                        organization={organization}
                        connectionId={connectionId}
                        workId={workId}
                        defaultLayout={props.defaultLayout}
                        initialResultTarget={initialTarget}
                        reportSources={reportSources}
                    />
                </SqlConsoleLayout>
            </div>
        </UpdateWorkspaceContext>
    );
}
