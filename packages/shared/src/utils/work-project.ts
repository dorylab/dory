import { DatabaseError } from '../errors/DatabaseError';
import type { AnalysisScope } from '../types/work-document';
import type { WorkProjectDraft } from '../types/work-project';
import { getAnalysisDatabases, getAnalysisKnowledgeModelIds } from './analysis-scope';

/** Auto inherits one axis of the project. An absent axis never becomes workspace-wide auto. */
export function resolveProjectSelection(project: WorkProjectDraft, selection?: AnalysisScope | null): AnalysisScope {
    const mode = selection?.connectionMode ?? (selection?.connectionIds.length ? 'manual' : 'auto');
    const knowledge = selection ? getAnalysisKnowledgeModelIds(selection) : [];
    const knowledgeMode = selection?.knowledgeMode ?? (knowledge.length ? 'manual' : 'auto');
    const connectionIds = [...new Set(mode === 'manual' ? selection?.connectionIds : mode === 'none' ? [] : project.connectionIds)];
    const knowledgeModelIds = [...new Set(knowledgeMode === 'manual' ? knowledge : knowledgeMode === 'none' ? [] : project.knowledgeModelIds)];
    if ((mode === 'manual' && !connectionIds.length) || (knowledgeMode === 'manual' && !knowledgeModelIds.length) || (!connectionIds.length && !knowledgeModelIds.length)) {
        throw new DatabaseError('Select at least one project resource.', 400);
    }
    const databases = new Map<string, string[]>();
    for (const id of connectionIds) {
        if (!project.connectionIds.includes(id)) throw new DatabaseError('Data source is outside this project.', 403);
        const allowed = Object.hasOwn(project.databasesByConnection, id) ? project.databasesByConnection[id] : undefined;
        const chosen = (mode === 'manual' ? getAnalysisDatabases(selection ?? undefined, id) : undefined) ?? allowed;
        if (chosen) {
            if (!chosen.length || (allowed && chosen.some(name => !allowed.includes(name)))) throw new DatabaseError('Database is outside this project.', 403);
            databases.set(id, [...new Set(chosen)]);
        }
    }
    if (knowledgeModelIds.some(id => !project.knowledgeModelIds.includes(id))) throw new DatabaseError('Knowledge base is outside this project.', 403);
    return {
        connectionMode: connectionIds.length ? 'manual' : 'none',
        connectionIds,
        databasesByConnection: Object.fromEntries(databases),
        knowledgeMode: knowledgeModelIds.length ? 'manual' : 'none',
        knowledgeModelIds,
    };
}

/** Compare server-resolved scopes, including database restrictions. Unknown or automatic provenance cannot establish compatibility. */
export function isWorkScopeCompatible(previous: AnalysisScope | null | undefined, next: AnalysisScope): boolean {
    if (!previous || !Array.isArray(previous.connectionIds) || previous.connectionMode === 'auto' || previous.knowledgeMode === 'auto') return false;
    if (previous.projectId && next.projectId && previous.projectId !== next.projectId) return false;
    const sources = next.knowledgeSourceIds;
    if (sources && previous.knowledgeSourceIds?.some(id => !sources.includes(id))) return false;
    if (getAnalysisKnowledgeModelIds(previous).some(id => !getAnalysisKnowledgeModelIds(next).includes(id))) return false;
    return previous.connectionIds.every(id => {
        if (!next.connectionIds.includes(id)) return false;
        const allowed = getAnalysisDatabases(next, id);
        const prior = getAnalysisDatabases(previous, id);
        return !allowed || Boolean(prior?.length && prior.every(value => allowed.includes(value)));
    });
}
