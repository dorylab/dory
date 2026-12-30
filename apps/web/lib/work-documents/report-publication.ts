import type { Locale } from '@dory/i18n/routing';
import { translate } from '@dory/i18n/translate';
import type { GrantAction, GrantRole, ResultScope } from '@dory/shared/types/report-grant';
import type { ReportLayout, ScenarioInput, WorkDocumentContent, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';

import { reportSimulationSchema, runSimulation, validateSimulationColumns } from './report-simulation';
import { reportNumber } from './format';
import { escapeHtml, layoutPrintStyles, reportGridHtml, workPrintStyles, workVisualHtml } from './render';
import { resolvedReport } from './report-core';
import { aggregateDashboardMetric, evidenceSource, matchingRows } from './report-dashboard';
import { reportColumns, reportLayoutItems, reportSlides, unifiedSlides, visibleReportItem } from './report-layout';

export type ReportShareKind = 'member' | 'organization' | 'link' | 'embed';
export type ReportShareSummary = {
    restricted?: boolean;
    id: string;
    kind: ReportShareKind;
    version: number;
    title: string;
    layout: ReportLayout;
    expiresAt: string;
    protected: boolean;
    actions: GrantAction[];
    role: GrantRole;
    follow: boolean;
    dynamic: boolean;
    grantRevision: number;
    email?: string | null;
    origin?: string | null;
};

function canPublish(visual: WorkVisual, evidence: WorkEvidence) {
    if (visual.type === 'metric' && visual.metric) {
        const cells = [visual.metric, ...(visual.metric.items ?? [])];
        return cells.every(cell => reportNumber(evidence.rows[cell.rowIndex]?.[cell.column]) !== null);
    }
    if (visual.type !== 'chart') return false;
    // Never stringify an object-valued category. It can contain unselected fields.
    const rows = visual.chartSpec ? visual.chartData?.data : evidence.rows;
    const category = visual.chartSpec ? 'xLabel' : visual.chart?.xKey;
    return Boolean(category && rows?.length && rows.every(row => row[category] == null || ['number', 'string', 'boolean'].includes(typeof row[category])));
}

export function publishableItems(content: WorkDocumentContent, layout: ReportLayout) {
    const resolved = resolvedReport(content);
    const visible = reportLayoutItems(resolved, layout).items.filter(item => visibleReportItem(content, layout, item.placement));
    const sources = new Set(visible.map(item => item.block.visualId));
    return visible.flatMap(item => {
        if (!item.block.visualId || (item.placement.binding?.sourceVisualId && !sources.has(item.placement.binding.sourceVisualId))) return [];
        const visual = resolved.visuals.find(candidate => candidate.id === item.block.visualId);
        const evidence = visual && resolved.evidence.find(candidate => candidate.artifactId === visual.evidenceId);
        const source = visual && evidenceSource(resolved, visual, item.placement.binding?.sourceVisualId);
        return visual && evidence && source && canPublish(visual, evidence) ? [{ ...item, visual, evidence, source }] : [];
    });
}

type PublicationItem = ReturnType<typeof publishableItems>[number];
function projectItem({ visual, evidence, source, placement }: PublicationItem, scope?: ResultScope) {
    if (!scope && !placement.binding?.metric) return { visual, evidence };
    if ((scope && !scope.values.length) || visual.chartSpec || visual.chartData) throw new Error('A scoped component requires source rows.');
    const rows = matchingRows(source, scope ? [scope] : []);
    if (!rows?.length) throw new Error('No approved data is available.');
    const subset = { ...source, rows, rowCount: rows.length };
    if (visual.type === 'chart') {
        if (source.artifactId !== evidence.artifactId || !canPublish(visual, subset)) throw new Error('Invalid chart binding.');
        return { visual, evidence: subset };
    }
    const metric = visual.metric;
    if (!metric || metric.items?.length || metric.comparison) throw new Error('Choose one metric without comparisons.');
    const binding = placement.binding?.metric;
    const amount = binding
        ? aggregateDashboardMetric(subset, binding)
        : rows.length === 1 && source.artifactId === evidence.artifactId
          ? reportNumber(rows[0][metric.column])
          : null;
    if (amount === null) throw new Error('Define the metric aggregation before publishing.');
    const ratio = binding?.mode === 'margin' || binding?.mode === 'ratio';
    const value = ratio && metric.format === 'percent' && metric.percentScale === 'whole' ? amount * 100 : amount;
    return { visual: { ...visual, metric: { ...metric, rowIndex: 0 } }, evidence: { ...subset, columns: [metric.column], rows: [{ [metric.column]: value }], rowCount: 1 } };
}

export type ReaderSelection = { narrow?: string; values?: number[] };
export type ReaderControls = {
    choices: string[];
    narrow?: string;
    inputs: Array<Omit<ScenarioInput, 'id' | 'defaultValue'> & { value: number }>;
};
type PresentationOptions = {
    title: string;
    version: number;
    layout: ReportLayout;
    itemIds: string[];
    locale: Locale;
    scope?: ResultScope;
    allowFilter?: boolean;
    simulationId?: string;
    scenario?: number[];
    selection?: ReaderSelection;
};

/** A formula can use only aggregates that are independently visible on the same source. */
export function eligibleSimulations(items: PublicationItem[]) {
    return items.filter(item => {
        const config = item.visual.simulation;
        if (!config || !reportSimulationSchema.safeParse(config).success) return false;
        const metrics = items.filter(other => other.visual.type === 'metric' && other.source.artifactId === item.source.artifactId).map(other => other.placement.binding?.metric);
        if (!metrics.some(metric => metric?.mode === 'count') && config.outputs.some(output => /\bcount\s*\(/.test(output.formula))) return false;
        try {
            validateSimulationColumns(
                config,
                metrics.flatMap(metric => (metric?.mode === 'sum' ? [metric.numerator] : [])),
            );
            return true;
        } catch {
            return false;
        }
    });
}

function projectSimulation(items: PublicationItem[], options: PresentationOptions, scope: ResultScope | undefined, controls: ReaderControls) {
    const { simulationId, scenario, selection, locale } = options;
    if (!simulationId) {
        if (scenario || selection?.values) throw new Error('Simulation not enabled.');
        return '';
    }
    const item = eligibleSimulations(items).find(candidate => candidate.placement.id === simulationId);
    const config = item?.visual.simulation;
    if (!item || !config) throw new Error('Missing approval for simulation inputs.');
    const source = item.source;
    const rows = matchingRows(source, scope ? [scope] : []);
    const values = selection?.values ?? scenario ?? config.inputs.map(input => input.baseline);
    if (!rows?.length || values.length !== config.inputs.length) throw new Error('Incomplete simulation.');
    const result = runSimulation(config, { ...source, rows, rowCount: rows.length }, new Map(config.inputs.map((input, i) => [input.id, values[i]])));
    if (!result.outputs) throw new Error('Invalid simulation.');
    controls.inputs = config.inputs.map(({ label, control, unit, minimum, maximum, step, baseline, options }, i) => ({
        label,
        control,
        unit,
        minimum,
        maximum,
        step,
        baseline,
        options,
        value: values[i],
    }));
    const label = (key: string) => escapeHtml(translate(locale, 'ReportGrant.' + key));
    const scenarioShown = Boolean(scenario || selection?.values);
    const assumptions = controls.inputs.map(input => escapeHtml(input.label + ' ' + input.value + (input.unit ?? ''))).join(' · ');
    const results = result.outputs.map(output => {
        const format = new Intl.NumberFormat(locale, { style: output.display === 'percent' ? 'percent' : 'decimal', minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const value = (n: number) => escapeHtml(format.format(n) + (output.unit ?? ''));
        if (!scenarioShown) return `<div><strong>${escapeHtml(output.label)}</strong> · ${label('actual')} ${value(output.actual)}</div>`;
        return `<div><strong>${escapeHtml(output.label)}</strong> · ${label('actual')} ${value(output.actual)} · ${label('simulated')} ${value(output.simulated)}</div>`;
    });
    if (!scenarioShown) return `<aside><h2>${label('actual')} · ${escapeHtml(item.visual.title)}</h2>${results.join('')}</aside>`;
    return `<aside><figure data-visual-type="metric"><h2>${label('simulation')} · ${escapeHtml(item.visual.title)}</h2><p>${label('assumptions')} · ${assumptions}</p>${results.join('')}</figure></aside>`;
}

/** No scripts, raw evidence, formulas or source IDs. Only explicitly approved controls and display values leave the server. */
export function projectPublication(content: WorkDocumentContent, options: PresentationOptions) {
    const { title, version, layout, itemIds, locale, allowFilter, selection } = options;
    const selected = new Set(itemIds);
    const items = publishableItems(content, layout).filter(item => selected.has(item.placement.id));
    if (!items.length || items.length !== itemIds.length || selected.size !== items.length) throw new Error('Invalid publication selection.');
    const allowed = options.scope;
    const choices =
        allowFilter && allowed
            ? [...new Set(allowed.values)].filter(value =>
                  items.every(({ source }) =>
                      source.rows.some(
                          row =>
                              Object.hasOwn(row, allowed.column) && ['number', 'string', 'boolean'].includes(typeof row[allowed.column]) && String(row[allowed.column]) === value,
                      ),
                  ),
              )
            : [];
    if ((allowFilter && !choices.length) || (selection?.narrow && !choices.includes(selection.narrow))) throw new Error('Invalid scope.');
    const scope = allowed && selection?.narrow ? { column: allowed.column, values: [selection.narrow] } : allowed;
    const controls: ReaderControls = { choices, narrow: selection?.narrow, inputs: [] };
    const simulation = projectSimulation(items, options, scope, controls);
    const unified = content.layouts?.unified;
    const rendered = new Map(
        items.map((item, index) => {
            const { placement } = item;
            const { visual, evidence } = projectItem(item, scope);
            const html = workVisualHtml({ ...visual, id: 'component-' + index }, evidence, false, locale);
            const className = unified ? 'columns-' + reportColumns(item) + (placement.rowStart ? ' row-start' : '') : 'span-' + (placement.span ?? 4);
            return [placement.id, `<div class="${className}">${html}</div>`];
        }),
    );
    const dashboard = content.layouts?.dashboardPages;
    const pages =
        layout === 'slides'
            ? unified
                ? unifiedSlides(items)
                : reportSlides(items)
            : (unified || layout === 'dashboard') && dashboard?.length
              ? dashboard
                    .filter(page => !page.hidden)
                    .map(page => items.filter(item => (item.placement.pageId ?? dashboard[0].id) === page.id))
                    .filter(page => page.length)
              : [items];
    const body = pages
        .map(
            (page, i) =>
                `<section id="page-${i + 1}" class="layout ${layout}${unified ? ' unified' : ''}">${reportGridHtml(page, unified, item => rendered.get(item.placement.id) ?? '')}</section>`,
        )
        .join('');
    const navigation =
        pages.length < 2
            ? ''
            : '<nav>' +
              pages.map((_, i) => `<label><input type="radio" name="page" value="${i + 1}" ${i === 0 ? 'checked' : ''}>${i + 1} / ${pages.length}</label>`).join('') +
              '</nav>';
    const pagination = pages.length < 2 ? '' : pages.map((_, i) => `nav:has(input[value="${i + 1}"]:checked)+main .layout:not(#page-${i + 1}){display:none}`).join('');
    const styles =
        'nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:1em}nav label{cursor:pointer;color:inherit;border:1px solid;border-radius:6px;padding:.4em .7em}aside{padding:1em 0;font-variant-numeric:tabular-nums}@media screen{' +
        pagination +
        '}@media print{nav,form{display:none}}';
    const html = `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${workPrintStyles}${layoutPrintStyles}${styles}</style></head><body><header><h1>${escapeHtml(title)}</h1><p>v${version}</p></header>${navigation}<main>${body}</main>${simulation}</body></html>`;
    return { html, controls };
}

export function renderReportPublication(content: WorkDocumentContent, options: PresentationOptions) {
    return projectPublication(content, options).html;
}
