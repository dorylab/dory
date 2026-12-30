'use client';

import { createPortal } from 'react-dom';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { useLayoutEffect, useMemo, useState, useRef } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { ReportCanvasBlock } from '@dory/shared/types/report-workspace';
import type { WorkDocumentContent, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';
import { createPaginatedRowModel, flexRender, globalFilteringFeature, rowPaginationFeature, tableFeatures, useTable } from '@tanstack/react-table';
import { sortableTableFeatures } from '@/components/@dory/ui/sticky-data-table/features';
import { Pencil } from 'lucide-react';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { useLocale, useTranslations } from 'next-intl';

import { completeRows } from '@/lib/work-documents/report-explore';
import { reportMetrics } from '@/lib/work-documents/format';
import { escapeHtml, renderWorkMarkdown, workTableFormatter, workVisualHtml } from '@/lib/work-documents/render';
import { canvasBlocks } from '@/lib/work-documents/report-canvas';
import { slideTableRows } from '@/lib/work-documents/report-layout';
import { reportOutline, editableReport, parseReport, resolvedReport } from '@/lib/work-documents/report-core';
import { useSnapshotTable } from './report-snapshot-context';

const ReportChart = dynamic(() => import('./report-chart'));

// Keep Marked's sanitized lists, citations and tables intact, including code
// nested inside them. The standalone HTML exporter still gets native pre/code.
function ReportProse({ html, ...props }: React.ComponentProps<'div'> & { html: string }) {
    const host = useRef<HTMLDivElement>(null);
    const markup = useMemo(() => ({ __html: html }), [html]);
    const [blocks, setBlocks] = useState<{ target: HTMLDivElement; language: string; value: string }[]>([]);
    useLayoutEffect(() => {
        const root = host.current;
        if (!root) return;
        const replacements = Array.from(root.querySelectorAll('pre > code'), code => {
            const pre = code.parentElement!;
            const target = document.createElement('div');
            target.className = 'my-3 min-w-0';
            const language = code.className.match(/language-(\S+)/)?.[1]?.toLowerCase() ?? '';
            const value = (code.textContent ?? '').replace(/\n$/, '');
            pre.replaceWith(target);
            return { target, pre, language, value };
        });
        setBlocks(replacements);
        return () => {
            for (const { target, pre } of replacements) target.replaceWith(pre);
        };
    }, [html]);
    return (
        <>
            <div {...props} ref={host} dangerouslySetInnerHTML={markup} />
            {blocks.map(({ target, language, value }, i) =>
                createPortal(
                    <SmartCodeBlock
                        label={language || undefined}
                        value={value}
                        type={
                            language === 'html'
                                ? 'html'
                                : language === 'markdown' || language === 'md'
                                  ? 'markdown'
                                  : language.includes('sql')
                                    ? 'sql'
                                    : language === 'json'
                                      ? 'json'
                                      : language
                                        ? 'text'
                                        : 'auto'
                        }
                    />,
                    target,
                    String(i),
                ),
            )}
        </>
    );
}

const snapshotTableFeatures = tableFeatures({
    ...sortableTableFeatures,
    globalFilteringFeature,
    rowPaginationFeature,
    paginatedRowModel: createPaginatedRowModel(),
});

export function SnapshotTable({
    placementId,
    evidence,
    compact = false,
    content,
    tableOffset,
}: {
    placementId?: string;
    tableOffset?: number;
    evidence: WorkEvidence;
    compact?: boolean;
    content?: WorkDocumentContent;
}) {
    const display = useMemo(() => workTableFormatter(evidence, content), [evidence, content]);
    const t = useTranslations('WorkDocuments.Report');
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const { sorting, setSorting, filter, setFilter, visibility, setVisibility } = useSnapshotTable(placementId);
    const columns = useMemo(
        () =>
            evidence.columns.map(column => ({
                id: column,
                accessorFn: (row: Record<string, unknown>) => row[column],
                header: column,
                cell: ({ getValue }: { getValue: () => unknown }) => display(column, getValue()),
            })),
        [evidence.columns, display],
    );
    const pageSize = 25;
    const searchable = evidence.rows.length > pageSize || !!filter;
    const selectColumns = searchable || evidence.columns.length > 6;
    const table = useTable({
        features: snapshotTableFeatures,
        data: evidence.rows,
        columns,
        state: { sorting, globalFilter: filter, columnVisibility: visibility },
        onSortingChange: setSorting,
        onGlobalFilterChange: setFilter,
        onColumnVisibilityChange: setVisibility,
        initialState: { pagination: { pageIndex: 0, pageSize } },
        globalFilterFn: 'includesString',
    });
    if (compact) {
        // Apply the same filters, sorting and visibility before slicing each slide.
        const offset = tableOffset ?? 0;
        const rows = table.getPrePaginatedRowModel().rows;
        const shown = rows.slice(offset, offset + slideTableRows);
        const total = filter ? rows.length : evidence.rowCount;
        return (
            <div>
                <div className="work-table-scroll" tabIndex={0}>
                    <table>
                        <thead>
                            <tr>
                                {table.getVisibleLeafColumns().map(column => (
                                    <th key={column.id}>{column.id}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map(row => (
                                <tr key={row.id}>
                                    {row.getVisibleCells().map(cell => (
                                        <td key={cell.id}>{display(cell.column.id, cell.getValue())}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <p className="text-xs text-muted-foreground">
                    {tableOffset === undefined ? (
                        evidenceT('DisplayRange', { shown: shown.length, total: total ?? rows.length })
                    ) : (
                        <>
                            {tableOffset + 1}–{tableOffset + shown.length}
                            {total !== null && ' / ' + total}
                        </>
                    )}
                </p>
            </div>
        );
    }
    return (
        <div>
            {selectColumns && (
                <div className="flex flex-wrap items-center gap-3">
                    {searchable && (
                        <Input className="max-w-xs" value={filter} onChange={event => setFilter(event.target.value)} placeholder={t('Filter')} aria-label={t('Filter')} />
                    )}
                    <details>
                        <summary className="cursor-pointer text-sm">{t('Columns')}</summary>
                        <div className="flex flex-wrap gap-3 py-2">
                            {table.getAllLeafColumns().map(column => (
                                <label key={column.id} className="text-sm">
                                    <input type="checkbox" className="accent-primary" checked={column.getIsVisible()} onChange={column.getToggleVisibilityHandler()} /> {column.id}
                                </label>
                            ))}
                        </div>
                    </details>
                </div>
            )}
            <div className="work-table-scroll" tabIndex={0}>
                <table>
                    <thead>
                        {table.getHeaderGroups().map(group => (
                            <tr key={group.id}>
                                {group.headers.map(header => (
                                    <th
                                        key={header.id}
                                        aria-sort={header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : 'none'}
                                    >
                                        <button onClick={header.column.getToggleSortingHandler()}>
                                            {flexRender(header.column.columnDef.header, header.getContext())}
                                            {header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ''}
                                        </button>
                                    </th>
                                ))}
                            </tr>
                        ))}
                    </thead>
                    <tbody>
                        {table.getRowModel().rows.map(row => (
                            <tr key={row.id}>
                                {row.getVisibleCells().map(cell => (
                                    <td className="min-w-28" key={cell.id}>
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {evidence.rowCount === 0 ? <p className="py-2 text-sm text-muted-foreground">{evidenceT('NoRows')}</p> : null}
            {table.getPageCount() > 1 && (
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <Button size="sm" variant="outline" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>
                        {t('Previous')}
                    </Button>
                    {table.state.pagination.pageIndex + 1} / {Math.max(1, table.getPageCount())} · {t('Rows', { count: table.getFilteredRowModel().rows.length })}
                    <Button size="sm" variant="outline" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
                        {t('Next')}
                    </Button>
                </div>
            )}
        </div>
    );
}
export function ReportComponentEdit({ visual, onEdit, inline }: { visual: WorkVisual; onEdit: () => void; inline?: boolean }) {
    const t = useTranslations('WorkDocuments.Report');
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        size="icon"
                        variant="outline"
                        className={
                            inline
                                ? 'report-component-edit absolute right-8 top-0 z-10 size-7 bg-background'
                                : 'report-component-edit absolute right-2 top-2 z-10 size-9 bg-background'
                        }
                        aria-label={t('EditNamedComponent', { title: visual.title })}
                        onClick={event => {
                            // The block editor selects the atomic node on mousedown.
                            // Restore the actual opener before the dialog captures it.
                            event.currentTarget.focus({ preventScroll: true });
                            onEdit();
                        }}
                    />
                }
            >
                <Pencil className="size-4" />
            </TooltipTrigger>
            <TooltipContent>{t('EditComponent')}</TooltipContent>
        </Tooltip>
    );
}

export function ReportVisual({
    placementId,
    content,
    visual,
    evidence,
    onEditComponent,
    onPointSelect,
    tableOffset,
    compact = false,
}: {
    placementId?: string;
    content?: WorkDocumentContent;
    compact?: boolean;
    tableOffset?: number;
    onPointSelect?: (value: string) => void;
    visual: WorkVisual;
    evidence: WorkEvidence;
    onEditComponent?: (id: string) => void;
}) {
    const t = useTranslations('WorkDocuments.Report');
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const chartText = useTranslations('DoryUI.ChartResult');
    const dashboardT = useTranslations('ReportDashboard');
    return (
        <figure className="report-wide group relative min-w-0 space-y-3" data-visual={visual.id}>
            {onEditComponent && <ReportComponentEdit visual={visual} onEdit={() => onEditComponent(visual.id)} />}
            <figcaption className="pr-12 text-sm font-medium leading-6">{visual.title}</figcaption>
            {evidence.pluginSource?.scope === 'topK' && <p className="text-xs text-muted-foreground">{chartText('TopK')}</p>}
            {evidence.pluginSource && evidence.truncated && <p className="text-xs text-muted-foreground">{chartText('Preview')}</p>}
            {visual.type === 'metric' ? (
                <div className="report-metric-grid grid gap-4 py-2">
                    {reportMetrics(visual, evidence).map((item, index) => (
                        <div key={index}>
                            {visual.metric?.items?.length || item.label !== visual.title ? <div className="mb-1 text-xs text-muted-foreground">{item.label}</div> : null}
                            <strong className="text-3xl tabular-nums">{item.value}</strong>
                            {item.comparison && (
                                <p>
                                    {t('Change')}: {item.comparison}
                                </p>
                            )}
                        </div>
                    ))}
                </div>
            ) : visual.type === 'chart' ? (
                <ReportChart placementId={placementId} visual={visual} evidence={evidence} onPointSelect={onPointSelect} />
            ) : (
                <SnapshotTable placementId={placementId} content={content} evidence={evidence} compact={compact} tableOffset={tableOffset} />
            )}
            {!compact && !completeRows(evidence) && (
                <p className="text-xs text-muted-foreground">
                    {evidence.truncated && dashboardT('preview') + ' · '}
                    {evidence.rowCount == null
                        ? evidenceT('UnknownRange', { shown: evidence.rows.length })
                        : evidenceT('DisplayRange', { shown: evidence.rows.length, total: evidence.rowCount })}
                </p>
            )}
        </figure>
    );
}
export function ReportBody({
    renderActions,
    onOpenSql,
    content,
    onEvidenceGroup,
    onEditComponent,
}: {
    content: WorkDocumentContent;
    renderActions?: (visual: WorkVisual) => React.ReactNode;
    onOpenSql?: (origin: { artifactId?: string; componentId?: string; section?: string }) => void;
    onEvidenceGroup?: (id: string) => void;
    onEditComponent?: (id: string) => void;
}) {
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const locale = normalizeLocale(useLocale());
    const labels = (html: string) =>
        html.replace(/(<a\b[^>]*data-evidence-group="([^"]+)"[^>]*>)[\s\S]*?<\/a>/g, (_match, opening: string, id: string) => {
            const count = content.evidenceGroups?.find(group => group.id === id)?.references.length ?? 0;
            return `${opening}${escapeHtml(evidenceT('ViewEvidence', { count }))}</a>`;
        });
    const groupClick = (event: React.MouseEvent) => {
        const link = event.target instanceof Element ? event.target.closest('[data-evidence-group]') : null;
        const id = link?.getAttribute('data-evidence-group');
        if (id && onEvidenceGroup) {
            event.preventDefault();
            event.stopPropagation();
            onEvidenceGroup(id);
        }
    };
    if (!content.format && !onOpenSql && !renderActions)
        return <ReportProse data-testid="work-markdown" className="report-prose" onClick={groupClick} html={labels(renderWorkMarkdown(content, true, undefined, locale))} />;
    let prepared: WorkDocumentContent;
    try {
        prepared = resolvedReport(content);
    } catch (error) {
        return (
            <p role="alert" className="text-destructive">
                {error instanceof Error ? error.message : 'Invalid report'}
            </p>
        );
    }
    const editable = editableReport(prepared);
    const parsed = parseReport(editable.body!, prepared.visuals);
    if (parsed.diagnostics.length)
        return (
            <p role="alert" className="text-destructive">
                {parsed.diagnostics.map(item => item.message).join('; ')}
            </p>
        );
    let offset = 0;
    const sections: React.ReactNode[] = [];
    const renderProse = (body: string, key: number) => (
        <ReportProse key={`prose-${key}`} className="report-prose" html={labels(renderWorkMarkdown({ ...prepared, format: undefined, markdown: body }, true, undefined, locale))} />
    );
    const headings = onOpenSql ? reportOutline(editable.body!, prepared.visuals).filter(node => node.kind === 'section' && node.id !== 'root') : [];
    const headingBlocks = onOpenSql ? canvasBlocks(editable).filter(block => block.kind === 'section') : [];
    const prose = (body: string, key: number) => {
        if (!onOpenSql) return renderProse(body, key);
        const chunks: React.ReactNode[] = [];
        let from = key;
        headings.forEach((heading, index) => {
            if (heading.start < key || heading.end > key + body.length) return;
            if (heading.start > from) chunks.push(renderProse(editable.body!.slice(from, heading.start), from));
            chunks.push(
                <div key={'heading-' + heading.start} className="group relative">
                    {renderProse(editable.body!.slice(heading.start, heading.end), heading.start)}
                    <Button
                        size="sm"
                        variant="ghost"
                        className="absolute right-0 top-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={() => onOpenSql({ section: headingBlocks[index].id })}
                    >
                        {evidenceT('OpenWorkspace')}
                    </Button>
                </div>,
            );
            from = heading.end;
        });
        if (from < key + body.length) chunks.push(renderProse(editable.body!.slice(from, key + body.length), from));
        return <div key={'section-' + key}>{chunks}</div>;
    };
    const occurrences = new Map<string, number>();
    for (const component of parsed.components) {
        sections.push(prose(editable.body!.slice(offset, component.start), offset));
        const visual = prepared.visuals.find(item => item.id === component.visualId)!;
        const occurrence = occurrences.get(visual.id) ?? 0;
        occurrences.set(visual.id, occurrence + 1);
        const evidence = prepared.evidence.find(item => item.artifactId === visual.evidenceId);
        if (!evidence) return <p role="alert">Missing report snapshot.</p>;
        sections.push(
            <div key={component.start} id={'visual:' + visual.id} className="group relative">
                {!content.format && !onOpenSql && !onEditComponent ? (
                    <div dangerouslySetInnerHTML={{ __html: workVisualHtml(visual, evidence, !renderActions, locale, prepared) }} />
                ) : (
                    <ReportVisual placementId={'v_' + occurrence + '_' + visual.id} content={prepared} visual={visual} evidence={evidence} onEditComponent={onEditComponent} />
                )}
                {renderActions && <div className="absolute top-0 right-0 z-10">{renderActions(visual)}</div>}
                {!renderActions && onOpenSql && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="absolute top-0 right-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={() => onOpenSql({ artifactId: evidence.artifactId, componentId: visual.id })}
                    >
                        {evidenceT('OpenWorkspace')}
                    </Button>
                )}
            </div>,
        );
        offset = component.end;
    }
    sections.push(prose(editable.body!.slice(offset), offset));
    return (
        <div data-testid="work-markdown" onClick={groupClick}>
            {sections}
        </div>
    );
}

/** Uses the same safe Markdown and snapshot renderers as the full report. */
export function ReportBlockView({
    block,
    content,
    onEvidenceGroup,
    definitions = '',
}: {
    block: ReportCanvasBlock;
    content: WorkDocumentContent;
    onEvidenceGroup?: (id: string) => void;
    definitions?: string;
}) {
    const t = useTranslations('WorkDocuments.Evidence');
    const locale = normalizeLocale(useLocale());
    if (block.visualId) {
        const visual = content.visuals.find(item => item.id === block.visualId);
        const evidence = content.evidence.find(item => item.artifactId === visual?.evidenceId);
        return visual && evidence ? <ReportVisual content={content} visual={visual} evidence={evidence} compact /> : <p role="alert">{t('Unavailable')}</p>;
    }
    const html = renderWorkMarkdown({ ...content, format: undefined, markdown: `${block.source}\n\n${definitions}` }, true, undefined, locale).replace(
        /(<a\b[^>]*data-evidence-group="([^"]+)"[^>]*>)[\s\S]*?<\/a>/g,
        (_match, opening: string, id: string) =>
            `${opening}${escapeHtml(t('ViewEvidence', { count: content.evidenceGroups?.find(group => group.id === id)?.references.length ?? 0 }))}</a>`,
    );
    return (
        <ReportProse
            className="report-prose"
            onClick={event => {
                const id = event.target instanceof Element ? event.target.closest('[data-evidence-group]')?.getAttribute('data-evidence-group') : null;
                if (id) {
                    event.preventDefault();
                    onEvidenceGroup?.(id);
                }
            }}
            html={html}
        />
    );
}
