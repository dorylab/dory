import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { isDeepStrictEqual } from 'node:util';

const stages = ['P1', 'P2', 'P3', 'P4'] as const;
export type WorkReportStage = (typeof stages)[number];

/** Runtime server policy. Only the disabled stage names are sent to the authenticated application shell. */
export function disabledWorkReportStages(): WorkReportStage[] {
    const names = (process.env.DORY_WORK_REPORT_DISABLED_STAGES ?? '')
        .toUpperCase()
        .split(/[\s,]+/)
        .filter(Boolean);
    // Do not silently enable a stage on a misspelt emergency setting.
    return names.some(name => !(stages as readonly string[]).includes(name)) ? [...stages] : stages.filter(stage => names.includes(stage));
}
export function workReportStageEnabled(stage: WorkReportStage) {
    return !disabledWorkReportStages().includes(stage);
}
/** The optional pilot list uses organization IDs already resolved by the server. */
export function unifiedReportWritesEnabled(organizationId?: string, conversion = false) {
    if (!workReportStageEnabled('P1') || process.env.DORY_UNIFIED_REPORTS === '0') return false;
    if (conversion && process.env.DORY_UNIFIED_REPORT_CONVERSION === '0') return false;
    const pilot = process.env.DORY_UNIFIED_REPORT_ORGANIZATIONS?.trim();
    return !pilot || Boolean(organizationId && pilot.split(/[\s,]+/).includes(organizationId));
}
export function requireWorkReportStage(stage: WorkReportStage) {
    if (!workReportStageEnabled(stage)) throw new DatabaseError('Work / Report ' + stage + ' is disabled by the server administrator.', 409);
}

/** A disabled stage must not take an unrelated job's lease or advance its next due date. */
export function reportJobMode(): 'refresh' | 'delivery' | 'both' | 'none' {
    if (process.env.DORY_REPORT_AUTOMATION_DISABLED === '1') return 'none';
    const refresh = workReportStageEnabled('P3');
    const delivery = workReportStageEnabled('P4');
    return refresh ? (delivery ? 'both' : 'refresh') : delivery ? 'delivery' : 'none';
}
export function reportJobEnabled(kind: 'refresh' | 'delivery') {
    const mode = reportJobMode();
    return mode === 'both' || mode === kind;
}

function interactionConfig({ layouts, visuals }: WorkDocumentContent) {
    return {
        pages: layouts?.dashboardPages,
        filters: layouts?.dashboardFilters,
        slides: layouts?.slides,
        breaks:
            layouts?.dashboard
                ?.filter(item => item.breakBefore)
                .map(item => item.id)
                .sort() ?? [],
        document:
            layouts?.document?.flatMap(({ id, binding, scenario }) => (binding || scenario ? [{ id, binding, scenario }] : [])).sort((a, b) => a.id.localeCompare(b.id)) ?? [],
        present: layouts?.defaultLayout === 'slides',
        dashboard:
            layouts?.dashboard
                ?.flatMap(({ id, pageId, binding, scenario }) => (pageId || binding || scenario ? [{ id, pageId, binding, scenario }] : []))
                .sort((a, b) => a.id.localeCompare(b.id)) ?? [],
        simulations: visuals.flatMap(({ id, simulation }) => (simulation ? [{ id, simulation }] : [])).sort((a, b) => a.id.localeCompare(b.id)),
    };
}

/** Keep ordinary document / dashboard editing available while freezing interactive configuration,
 * including proposals prepared before the rollback. Existing static snapshots are not rewritten. */
export function requireReportContentWrite(previous: WorkDocumentContent, next: WorkDocumentContent, organizationId?: string) {
    requireWorkReportStage('P1');
    if ((previous.layouts?.unified || next.layouts?.unified) && !unifiedReportWritesEnabled(organizationId, !previous.layouts?.unified))
        throw new DatabaseError('Unified report editing is paused.', 409);
    if (!workReportStageEnabled('P3') && !isDeepStrictEqual(interactionConfig(previous), interactionConfig(next))) requireWorkReportStage('P3');
}

type Queue = { drafts: { id: string; text: string }[] };
export function requireQueueEdit(current: Queue, next: Queue) {
    if (workReportStageEnabled('P2')) return;
    // Keep cancellation available while preventing insertion, edits and reordering. saveQueue
    // checks the expected revision transactionally after this comparison.
    const keep = new Set(next.drafts.map(draft => draft.id));
    if (
        !isDeepStrictEqual(
            current.drafts.filter(draft => keep.has(draft.id)),
            next.drafts,
        )
    )
        requireWorkReportStage('P2');
}
