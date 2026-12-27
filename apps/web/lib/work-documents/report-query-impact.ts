import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent, WorkVisual, WorkEvidence } from '@dory/shared/types/work-document';

import { reportLayoutItems } from './report-layout';
import { simulationColumns } from './report-simulation';
import { chartFields } from './workspace-presentation';

/** Binding replacement is per visual. Readers of the same old snapshot keep it.
 * Dashboard cells that explicitly follow this visual, however, move with it.
 */
export function reportQueryImpact(content: WorkDocumentContent, candidate: WorkVisual, proposed: WorkEvidence) {
    const target = content.visuals.find(item => item.id === candidate.id);
    const previous = content.evidence.find(item => item.artifactId === target?.evidenceId);
    const before = previous?.columns ?? [];
    const affected = new Map<string, Set<string>>();
    function mark(visualId: string, fields: string[]) {
        const known = affected.get(visualId) ?? new Set<string>();
        for (const field of fields) known.add(field);
        affected.set(visualId, known);
    }
    mark(candidate.id, [...chartFields(candidate), ...(candidate.simulation ? simulationColumns(candidate.simulation) : [])]);
    for (const layout of ['document', 'dashboard', 'slides'] as const) {
        if (!content.layouts || (!content.layouts[layout]?.length && !(layout === 'dashboard' && content.layouts.dashboardFilters?.length))) continue;
        for (const { block, placement } of reportLayoutItems(content, layout).items) {
            const id = block.visualId;
            if (!id) continue;
            const { scenario, binding } = placement;
            if (scenario && id === candidate.id) mark(id, [scenario.revenue, scenario.cost]);
            if (layout !== 'dashboard') continue;
            const sourceId = binding?.sourceVisualId ?? id;
            if (sourceId === candidate.id) {
                const { metric, filters } = binding ?? {};
                if (metric) mark(id, metric.mode === 'count' ? [] : [metric.numerator, ...(metric.denominator ? [metric.denominator] : [])]);
                if (filters)
                    mark(
                        id,
                        filters.map(filter => filter.column),
                    );
                else if (metric || (candidate.type !== 'metric' && !candidate.chartSpec)) {
                    // A matching result column is the default mapping even without manual placement settings.
                    const pageId = placement.pageId ?? content.layouts.dashboardPages?.[0]?.id;
                    const defaults = content.layouts.dashboardFilters?.filter(item => (!item.pageId || item.pageId === pageId) && before.includes(item.column));
                    if (defaults?.length)
                        mark(
                            id,
                            defaults.map(item => item.column),
                        );
                }
            }
            if (binding?.drill && (binding.drill.detailVisualId ?? sourceId) === candidate.id) mark(id, binding.drill.columns);
        }
    }
    const components = content.visuals.flatMap(item => {
        const linked = affected.has(item.id);
        if (!linked && item.evidenceId !== target?.evidenceId) return [];
        const fields = affected.get(item.id) ?? new Set<string>();
        if (!linked && item.evidenceId === target?.evidenceId) {
            for (const key of chartFields(item)) fields.add(key);
            if (item.simulation) for (const key of simulationColumns(item.simulation)) fields.add(key);
        }
        return [{ id: item.id, title: item.title, linked, missing: [...fields].filter(key => !proposed.columns.includes(key)) }];
    });
    return { previous, components, added: proposed.columns.filter(key => !before.includes(key)), removed: before.filter(key => !proposed.columns.includes(key)) };
}

export function validateReportReplacement(content: WorkDocumentContent, candidate: WorkVisual, proposed: WorkEvidence) {
    const invalid = reportQueryImpact(content, candidate, proposed).components.filter(item => item.linked && item.missing.length);
    if (invalid.length)
        throw new DatabaseError('Report fields changed. Update the affected components: ' + invalid.map(item => item.title + ' (' + item.missing.join(', ') + ')').join(', '), 400);
}
