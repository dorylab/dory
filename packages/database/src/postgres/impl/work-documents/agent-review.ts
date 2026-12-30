import { isDeepStrictEqual } from 'node:util';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent, WorkVisual } from '@dory/shared/types/work-document';

type Report = { title: string; content: WorkDocumentContent };
export type WorkingProposal = { draftId: string; userId: string; baseRevision: number; revision: number };
type ReviewContent = WorkDocumentContent & { workingProposal?: WorkingProposal; pendingEdit?: { token: string; submittedAt: string } };

// This server-only marker exists exclusively in report_agent_drafts, never in saved versions.
export function workingProposal(content: ReviewContent) {
    return content.workingProposal;
}

export function reviewMarker(content: ReviewContent) {
    return content.pendingEdit;
}

export function agentContent({ pendingEdit: _marker, workingProposal: _working, ...content }: ReviewContent): WorkDocumentContent {
    return content;
}

export function approvedContent(draft: ReviewContent, reviewedIds: string[] = []): WorkDocumentContent {
    const content = agentContent(draft);
    const required = new Set(content.evidenceGroups?.filter(group => group.needsReview).map(group => group.id));
    if (reviewedIds.some(id => !required.delete(id)) || required.size) throw new DatabaseError('Confirm each changed evidence group before saving.', 400);
    return { ...content, evidenceGroups: content.evidenceGroups?.map(group => (reviewedIds.includes(group.id) ? { ...group, needsReview: false } : group)) };
}

function dataBinding(visual: WorkVisual) {
    const { chart, ...binding } = visual;
    if (!chart) return binding;
    const { type: _type, seriesLayout: _layout, options, ...fields } = chart;
    const { colorPreset: _color, stacked: _stacked, ...other } = options ?? {};
    return { ...binding, chart: { ...fields, ...other } };
}

// Position and size are presentation. Calculations, scenarios, and the scope of filters
// remain part of the data contract, even when visual IDs and SQL have not changed.
function layoutBindings(content: WorkDocumentContent) {
    const layouts = content.layouts;
    const filters = layouts?.dashboardFilters ?? [];
    const placements = (['document', 'dashboard', 'slides'] as const).flatMap(layout =>
        (layouts?.[layout] ?? [])
            .filter(item => item.binding || item.scenario || (layout === 'dashboard' && filters.some(field => field.pageId)))
            .map(item => ({
                layout,
                id: item.id,
                binding: item.binding,
                scenario: item.scenario,
                pageId: layout === 'dashboard' && filters.some(field => field.pageId) ? (item.pageId ?? layouts?.dashboardPages?.[0]?.id) : undefined,
            })),
    );
    return { filters, placements: placements.sort((a, b) => a.id.localeCompare(b.id)) };
}

export function reportEditReasons(current: Report, proposed: Report) {
    const before = current.content;
    const after = proposed.content;
    const reasons: Array<'data' | 'removed' | 'fields' | 'text' | 'evidence'> = [];
    if (!isDeepStrictEqual(before.evidence, after.evidence)) reasons.push('data');
    if (!isDeepStrictEqual(before.evidenceGroups ?? [], after.evidenceGroups ?? []) || !isDeepStrictEqual(before.knowledge, after.knowledge)) reasons.push('evidence');
    if (before.visuals.some(visual => !after.visuals.some(next => next.id === visual.id))) reasons.push('removed');
    if (
        !isDeepStrictEqual(layoutBindings(before), layoutBindings(after)) ||
        after.visuals.some(visual => {
            const prior = before.visuals.find(item => item.id === visual.id);
            return !prior || !isDeepStrictEqual(dataBinding(prior), dataBinding(visual));
        })
    )
        reasons.push('fields');
    if (current.title !== proposed.title || (before.body ?? before.markdown) !== (after.body ?? after.markdown)) reasons.push('text');
    return reasons;
}

export function needsAgentReview(current: Report & { status: 'draft' | 'ready'; revision: number }, proposed: Report) {
    if (proposed.content.evidenceGroups?.some(group => group.needsReview)) return true;
    const opening = current.content.body ?? current.content.markdown;
    // An empty report or an untouched introduction may be completed for the first time.
    const initial =
        current.status === 'draft' &&
        current.revision === 1 &&
        !current.content.visuals.length &&
        !current.content.evidence.length &&
        (!opening.trim() || ((proposed.content.body ?? proposed.content.markdown).startsWith(opening) && proposed.title === current.title));
    return !initial && reportEditReasons(current, proposed).length > 0;
}

export function assertTargetVisual(current: Report, proposed: Report, targetId: string) {
    const others = (content: WorkDocumentContent) => content.visuals.filter(visual => visual.id !== targetId);
    if (
        !current.content.visuals.some(visual => visual.id === targetId) ||
        !proposed.content.visuals.some(visual => visual.id === targetId) ||
        !isDeepStrictEqual(others(current.content), others(proposed.content)) ||
        !isDeepStrictEqual(layoutBindings(current.content), layoutBindings(proposed.content)) ||
        current.title !== proposed.title ||
        (current.content.body ?? current.content.markdown) !== (proposed.content.body ?? proposed.content.markdown) ||
        !isDeepStrictEqual(current.content.evidenceGroups ?? [], proposed.content.evidenceGroups ?? [])
    )
        throw new DatabaseError('Only the selected component may be updated.', 403);
}
