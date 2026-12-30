import type { ReportLayout, ReportLayouts, ReportPlacement, WorkDocumentContent, WorkDocumentView } from '@dory/shared/types/work-document';
import type { ReportCanvasBlock } from '@dory/shared/types/report-workspace';
import type { Nodes } from 'mdast';

import { referencedEvidence, workReferences } from './markdown';
import { visiblePage } from './report-dashboard';
import { canvasBlocks } from './report-canvas';
import { editableReport, parseReport, reportEmbeds, reportTagSource, resolvedReport } from './report-core';
import { canonicalValue } from './workspace-presentation';

export type LayoutItem = { block: ReportCanvasBlock; placement: ReportPlacement; tableOffset?: number };
export const slideTableRows = 5;

/** Offset is transient. Only the already projected rows are eligible for pagination. */
export function slideTableEvidence<T extends WorkDocumentContent['evidence'][number]>(source: T, offset?: number): T {
    return offset === undefined ? source : { ...source, rows: source.rows.slice(offset, offset + slideTableRows) };
}

/** Adapt a legacy snapshot without rewriting the version or changing the MDX. */
export function toUnifiedReport(content: WorkDocumentContent): WorkDocumentContent {
    const old = content.layouts;
    if (old?.unified) return content;
    const layouts: ReportLayouts = { version: 1, defaultLayout: 'dashboard', unified: true };
    if (!old) return { ...content, layouts };
    if (old.dashboardFilters) layouts.dashboardFilters = old.dashboardFilters;
    if (old.dashboardPages) layouts.dashboardPages = old.dashboardPages;
    if (old.textBlocks) layouts.textBlocks = old.textBlocks;
    // Prefer the explicit grid. Fall back to the author's default order, then prose order.
    const primary = [old.dashboard, old[old.defaultLayout], old.document, old.slides].find(list => list?.length);
    if (primary) {
        const overrides = new Map<string, ReportPlacement>();
        for (const list of [primary, old.dashboard, old.document, old.slides]) {
            for (const placement of list ?? []) {
                const previous = overrides.get(placement.id);
                const merged = { ...placement, ...previous };
                // A secondary-only reference has no place on the primary canvas. Keep it recoverable
                // in the editor but never expose it in a presentation or a newly generated export.
                if (placement.hidden || (!previous && list !== primary)) merged.hidden = true;
                if (placement.breakBefore) merged.breakBefore = true;
                overrides.set(placement.id, merged);
            }
        }
        layouts.dashboard = [...overrides.values()];
    }
    return { ...content, layouts };
}

export function visibleReportItem(content: WorkDocumentContent, layout: ReportLayout, placement: ReportPlacement) {
    return !placement.hidden && (!(content.layouts?.unified || layout === 'dashboard') || visiblePage(content, placement));
}

export function reportColumns({ block, placement }: LayoutItem): number {
    return block.visualId ? (placement.columns ?? (placement.span ?? 4) * 3) : 12;
}

/** Snap only a complete pair. Other 7- or 5-column cards retain their normal widths. */
export function reportPairRatio(row: LayoutItem[]) {
    if (row.length !== 2 || reportColumns(row[0]) + reportColumns(row[1]) !== 12) return;
    if (reportColumns(row[0]) === 7) return '3-2';
    if (reportColumns(row[0]) === 5) return '2-3';
}

export function reportWidth(columns: number): Pick<ReportPlacement, 'span' | 'columns'> {
    const size = Math.max(3, Math.min(12, Math.round(columns)));
    return { columns: size, span: size <= 4 ? 1 : size <= 7 ? 2 : size <= 10 ? 3 : 4 };
}

/** Respect logical rows at the authored desktop width even when a narrow viewport stacks cards. */
export function reportRows<T extends LayoutItem>(items: T[], includeHidden = false): T[][] {
    const rows: T[][] = [];
    let occupied = 0;
    for (const item of items) {
        if (!includeHidden && item.placement.hidden) continue;
        const size = reportColumns(item);
        if (!rows.length || item.placement.rowStart || occupied + size > 12 || item.placement.pageId !== rows.at(-1)?.[0].placement.pageId) {
            rows.push([]);
            occupied = 0;
        }
        rows[rows.length - 1].push(item);
        occupied += size;
    }
    return rows;
}

/** Dropping on a card's left or right edge shares that row. Keep page membership,
 * hidden placements and bindings intact. The middle of a card remains a reorder target. */
export function joinReportRow(items: LayoutItem[], sourceId: string, targetId: string, edge: 'left' | 'right') {
    const source = items.find(item => item.placement.id === sourceId);
    const target = items.find(item => item.placement.id === targetId);
    if (!source?.block.visualId || !target?.block.visualId || source === target || source.placement.pageId !== target.placement.pageId) return;
    if (source.placement.hidden || target.placement.hidden) return;
    const row = reportRows(items)
        .find(group => group.includes(target))
        ?.filter(item => item !== source);
    if (!row || row.length >= 4) return;
    const ordered = items.filter(item => item !== source);
    ordered.splice(ordered.indexOf(target) + (edge === 'right' ? 1 : 0), 0, source);
    const width = reportWidth(12 / (row.length + 1));
    const first = ordered.find(item => item === source || row.includes(item));
    return ordered.map(item => (item === source || row.includes(item) ? { ...item.placement, ...width, rowStart: item === first } : item.placement));
}

function blocksForLayout(content: WorkDocumentContent) {
    const editable = editableReport(content);
    const parsed = parseReport(editable.body!, editable.visuals);
    if (parsed.diagnostics.length) throw new Error(parsed.diagnostics[0].message);
    const definitions: { id: string; source: string }[] = [];
    const links = new Map<string, Set<string>>();
    const counts = new Map<string, number>();
    const permanent = new Map((content.layouts?.textBlocks ?? []).map(item => [item.anchor, item.id]));
    const usedTextIds = new Set<string>();
    // Keep the MDX node index separate from the displayed order. Definitions have
    // no placement and dashboard-only cards have no corresponding source node.
    const sourceIds: (string | undefined)[] = [];
    const blocks = canvasBlocks(editable).flatMap((block, index) => {
        const node = parsed.tree?.children[index];
        if (node?.type === 'definition') {
            sourceIds[index] = undefined;
            definitions.push({ id: node.identifier, source: block.source });
            return [];
        }
        if (!block.visualId) {
            const stable = permanent.get(block.id);
            if (stable && !usedTextIds.has(stable)) block = { ...block, id: stable };
            usedTextIds.add(block.id);
        }
        const collectLinks = (child: Nodes) => {
            if (child.type === 'linkReference') {
                const ids = links.get(block.id) ?? new Set<string>();
                ids.add(child.identifier);
                links.set(block.id, ids);
            }
            if ('children' in child) child.children.forEach(collectLinks);
        };
        if (node) collectLinks(node);
        // Restricted MDX can contain standalone Markdown references and repeated charts.
        const visualId =
            block.visualId ??
            (node?.type === 'paragraph' && node.children.length === 1 && node.children[0].type === 'image'
                ? /^dory:\/\/visual\/([a-zA-Z0-9_-]+)$/.exec(node.children[0].url)?.[1]
                : undefined);
        if (!visualId) {
            sourceIds[index] = block.id;
            return [block];
        }
        const visual = editable.visuals.find(v => v.id === visualId)!;
        const indexOfVisual = counts.get(visualId) ?? 0;
        counts.set(visualId, indexOfVisual + 1);
        const id = 'v_' + indexOfVisual + '_' + visualId;
        sourceIds[index] = id;
        return [{ ...block, title: visual.title, kind: visual.type, visualId, id }];
    });
    return { blocks, sourceIds, definitions, links };
}

function width(block: ReportCanvasBlock, content: WorkDocumentContent): ReportPlacement['span'] {
    if (block.kind === 'chart') return 2;
    if (block.kind !== 'metric') return 4;
    const count = content.visuals.find(v => v.id === block.visualId)?.metric?.items?.length ?? 1;
    return count > 2 ? 4 : count === 2 ? 2 : 1;
}

/** Automatic layout only. Keep the original document, including repeated embeds, intact. */
function autoArrange(items: LayoutItem[], content: WorkDocumentContent) {
    const visuals = new Map(content.visuals.map(v => [v.id, v]));
    const charts = new Map<string, string>();
    for (const [i, item] of items.entries()) {
        const { block, placement } = item;
        const next = items[i + 1]?.block;
        if (block.kind === 'section' && next?.visualId && /^#{1,6}\s+[^\n]+$/.test(block.source.trim())) {
            const title = next.title.trim();
            const label = block.source.replace(/^#+\s+/, '').trim();
            if (label === title || label === title.replace(/\s*[（(](?:元|万元|亿元|%|CNY|USD|RMB|¥)[）)]$/i, '')) placement.hidden = true;
        }
        // Legacy AI drafts sometimes contain the same chart as both a tool alias and an explicit ID.
        if (block.kind === 'chart' && block.visualId) {
            const visual = visuals.get(block.visualId);
            if (!visual?.chart) continue;
            const key = canonicalValue({ ...visual, id: undefined });
            const previous = charts.get(key);
            if (previous && previous.startsWith('chat-chart-') !== visual.id.startsWith('chat-chart-')) placement.hidden = true;
            else charts.set(key, visual.id);
        }
    }
    const visible = items.filter(item => !item.placement.hidden);
    for (const [i, { block, placement }] of visible.entries()) {
        const left = visible[i - 1]?.block.kind;
        const right = visible[i + 1]?.block.kind;
        if (block.kind === 'metric' && left !== 'metric' && right !== 'metric') placement.span = 4;
        if (block.kind === 'chart' && left !== 'chart' && right !== 'chart' && right !== 'table') placement.span = 4;
        if (block.kind === 'table' && left === 'chart' && visible[i - 2]?.block.kind !== 'chart') placement.span = 2;
    }
}

/** Saved layouts only contain references. New content remains visible, stale IDs never render. */
export function reportLayoutItems(content: WorkDocumentContent, layout: ReportLayout) {
    if (content.layouts?.unified) layout = 'dashboard';
    const { blocks, sourceIds, definitions, links } = blocksForLayout(content);
    const pending = new Map(blocks.map(block => [block.id, block]));
    // Detached visuals appear only on the layouts that still explicitly reference them.
    const saved = content.layouts?.[layout];
    if (layout !== 'document' && saved) {
        const retained = new Set(saved.map(item => item.id));
        for (const visual of content.visuals) {
            const id = 'v_0_' + visual.id;
            if (retained.has(id) && !pending.has(id)) pending.set(id, { id, kind: visual.type, title: visual.title, visualId: visual.id, source: reportTagSource(visual) });
        }
    }
    const items: LayoutItem[] = [];
    for (const placement of saved ?? []) {
        const block = pending.get(placement.id);
        if (!block) continue;
        items.push({ block, placement });
        pending.delete(placement.id);
    }
    // New prose and components go beside the next surviving MDX anchor, even if the
    // author already laid out the rest of the report. Keep detached overrides intact.
    if (content.layouts?.unified && items.length && pending.size) {
        const before = new Map<string, LayoutItem[]>();
        let additions: LayoutItem[] = [];
        for (const block of blocks) {
            if (pending.has(block.id)) {
                additions.push({ block, placement: { id: block.id, span: width(block, content) } });
            } else if (additions.length) {
                before.set(block.id, additions);
                additions = [];
            }
        }
        const ordered = items.flatMap(item => [...(before.get(item.placement.id) ?? []), item]);
        items.splice(0, items.length, ...ordered, ...additions);
    } else {
        for (const block of pending.values()) items.push({ block, placement: { id: block.id, span: layout === 'document' ? 4 : width(block, content) } });
    }
    if (layout !== 'document' && !content.layouts?.[layout]) autoArrange(items, content);
    if (content.layouts?.unified) {
        for (const item of items) {
            if (!item.block.visualId) item.placement = { ...item.placement, span: 4, columns: 12 };
        }
    }
    const used = new Set<string>();
    for (const item of items) if (visibleReportItem(content, layout, item.placement)) links.get(item.block.id)?.forEach(id => used.add(id));
    // Markdown uses the first definition. Do not package unused URLs or shadowed definitions.
    return {
        items,
        sourceIds,
        definitions: definitions
            .filter(entry => used.delete(entry.id))
            .map(entry => entry.source)
            .join('\n'),
    };
}

/** Preserve a source-independent ID for every text block. Reuse edited IDs only in
 * unambiguous gaps between surviving anchors, never across moved sections. */
export function reconcileLayouts(previous: WorkDocumentContent, next: WorkDocumentContent, layouts?: ReportLayouts, insertionPage?: string): ReportLayouts | undefined {
    if (!layouts || next.diagnostics?.length || previous.diagnostics?.length) return layouts;
    const raw = blocksForLayout({ ...next, layouts: undefined }).blocks;
    const oldRaw = blocksForLayout({ ...previous, layouts: undefined }).blocks;
    const old = blocksForLayout(previous).blocks;
    const prior = new Map(oldRaw.map((block, i) => [block.id, i]));
    const ids = raw.map(block => (prior.has(block.id) ? old[prior.get(block.id)!].id : ''));
    const anchored = [-1, ...ids.flatMap((id, i) => (id ? [i] : [])), raw.length];
    const inUse = new Set(ids.filter(Boolean));
    for (let i = 1; i < anchored.length; i++) {
        const lo = anchored[i - 1],
            hi = anchored[i];
        const oldLo = lo === -1 ? -1 : prior.get(raw[lo].id)!;
        const oldHi = hi === raw.length ? old.length : prior.get(raw[hi].id)!;
        const remaining = old.slice(oldLo + 1, oldHi).filter(block => !block.visualId && !inUse.has(block.id));
        const gap = raw.slice(lo + 1, hi).filter(block => !block.visualId);
        if (remaining.length !== gap.length || remaining.some((block, i) => block.kind !== gap[i].kind)) continue;
        let index = 0;
        for (let j = lo + 1; j < hi; j++)
            if (!raw[j].visualId) {
                ids[j] = remaining[index++].id;
                inUse.add(ids[j]);
            }
    }
    const textBlocks = raw.flatMap((block, i) => {
        if (block.visualId) {
            ids[i] = block.id;
            return [];
        }
        let id = ids[i] || block.id;
        if (!ids[i]) {
            while (inUse.has(id)) id += 'x';
            inUse.add(id);
            ids[i] = id;
        }
        return [{ id, anchor: block.id }];
    });
    const keep = new Set(ids);
    const visualIds = new Set(next.visuals.map(visual => 'v_0_' + visual.id));
    const result: ReportLayouts = { ...layouts, textBlocks };
    const previouslyEmbedded = new Set(old.filter(block => block.visualId).map(block => block.id));
    for (const layout of ['document', 'dashboard', 'slides'] as const) {
        // Removing a block in the unified editor also removes its placement. A historical
        // dashboard-only visual has no body anchor and stays available until explicitly removed.
        if (layouts[layout])
            result[layout] = layouts[layout].filter(
                item => keep.has(item.id) || (layout !== 'document' && visualIds.has(item.id) && (!layouts.unified || !previouslyEmbedded.has(item.id))),
            );
    }
    // An unplaced block defaults to the first tab. When editing another tab,
    // keep newly inserted paragraphs and components on the page being edited.
    if (result.unified && insertionPage && insertionPage !== result.dashboardPages?.[0]?.id && result.dashboardPages?.some(page => page.id === insertionPage && !page.hidden)) {
        const existing = new Set([...old.map(block => block.id), ...(result.dashboard ?? []).map(placement => placement.id)]);
        if (ids.some(id => !existing.has(id))) {
            result.dashboard = reportLayoutItems({ ...next, layouts: result }, 'dashboard').items.map(({ placement }) =>
                existing.has(placement.id) ? placement : { ...placement, pageId: insertionPage },
            );
        }
    }
    return result;
}

/** A slide boundary belongs to its whole row. A heading travels with its first row
 * unless the author deliberately splits them. Large content stays scrollable. */
export function unifiedSlides(items: LayoutItem[], tableRows?: (item: LayoutItem) => number) {
    const rows = reportRows(items);
    const pages: LayoutItem[][] = [];
    let units = 0;
    const height = (row: LayoutItem[]) =>
        Math.max(
            ...row.map(({ block }) => {
                if (block.kind === 'section') return 1;
                if (block.kind === 'metric') return 2;
                if (block.kind === 'chart') return 6;
                if (block.kind === 'table') return 8;
                return Math.min(8, Math.ceil(block.source.length / 120) + 1);
            }),
        );
    for (const [index, row] of rows.entries()) {
        const size = height(row);
        const next = rows[index + 1];
        const heading = row[0].block.kind === 'section';
        const following = heading && next && !next.some(item => item.placement.breakBefore) ? height(next) : 0;
        const newPage =
            !pages.length || row.some(item => item.placement.breakBefore) || row[0].placement.pageId !== rows[index - 1]?.[0].placement.pageId || units + size + following > 9;
        if (newPage) {
            pages.push([]);
            units = 0;
        }
        const count = row.length === 1 && row[0].block.kind === 'table' && row[0].block.visualId ? (tableRows?.(row[0]) ?? 0) : 0;
        if (count > slideTableRows) {
            pages[pages.length - 1].push({ ...row[0], tableOffset: 0 });
            for (let offset = slideTableRows; offset < count; offset += slideTableRows) {
                pages.push([{ ...row[0], tableOffset: offset }]);
            }
        } else pages[pages.length - 1].push(...row);
        units += size;
    }
    return pages;
}

export function reportSlides(items: LayoutItem[]) {
    const pages: LayoutItem[][] = [];
    let units = 0;
    for (const item of items) {
        if (item.placement.hidden) continue;
        const heading = item.block.kind === 'section';
        const size = heading
            ? 1
            : item.block.kind === 'text'
              ? Math.min(8, Math.ceil(item.block.source.length / 120) + 1)
              : item.block.kind === 'metric'
                ? (item.placement.span ?? 1)
                : item.block.kind === 'chart'
                  ? (item.placement.span ?? 2) * 2
                  : 8;
        if (!pages.length || item.placement.breakBefore || (heading && units > 1) || units + size > 9) {
            pages.push([]);
            units = 0;
        }
        pages[pages.length - 1].push(item);
        units += size;
    }
    return pages;
}

/** Move a page without changing the underlying content or any other layout. */
export function moveReportSlide(items: LayoutItem[], from: number, to: number) {
    const pages = reportSlides(items);
    if (!pages[from] || !pages[to] || from === to) return items.map(item => item.placement);
    pages.splice(to, 0, ...pages.splice(from, 1));
    const sequence = pages.flatMap(page => page.map(({ placement }, index) => ({ ...placement, breakBefore: index === 0 })));
    let i = 0;
    return items.map(item => (item.placement.hidden ? item.placement : sequence[i++]));
}

/** A portable single-layout export must not contain unused bindings, SQL evidence or hidden definitions. */
export function layoutExport(document: WorkDocumentView, layout: ReportLayout): WorkDocumentView {
    const original = editableReport(resolvedReport(document.content));
    const { items, definitions } = reportLayoutItems(original, layout);
    const blocks = items.filter(item => visibleReportItem(original, layout, item.placement)).map(item => item.block.source);
    const body = [...blocks, definitions].filter(Boolean).join('\n\n');
    const parsed = parseReport(body, original.visuals);
    if (parsed.diagnostics.length) throw new Error(parsed.diagnostics[0].message);
    const markdown = parsed.presentation;
    const groups = workReferences(markdown).evidenceGroups;
    const evidenceGroups = original.evidenceGroups?.filter(group => groups.includes(group.id));
    const { ids, visuals } = referencedEvidence(markdown, original.visuals, evidenceGroups);
    const evidence = original.evidence.filter(item => ids.includes(item.artifactId));
    return { ...document, content: { ...original, body, markdown, visuals, evidence, evidenceGroups, embeds: reportEmbeds(visuals, evidence), layouts: undefined, knowledge: [] } };
}
