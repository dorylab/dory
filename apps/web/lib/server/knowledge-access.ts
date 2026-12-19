import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds } from '@dory/shared/utils/analysis-scope';

export type KnowledgeScope = Pick<AnalysisScope, 'knowledgeMode' | 'knowledgeModelId' | 'knowledgeModelIds' | 'knowledgeSourceIds'> & { connectionIds?: string[] };
export type KnowledgeAccess = { disabled: boolean; modelId?: string | null; modelIds?: string[]; connectionIds: string[] | null; authorizedSourceIds?: string[] | null };

export function runKnowledgeScope(scope?: AnalysisScope, connectionId?: string | null, tableConnections: string[] = []): KnowledgeScope {
    const selected = scope?.connectionMode === 'auto' ? tableConnections : (scope?.connectionIds ?? (connectionId ? [connectionId] : []));
    return {
        knowledgeMode: scope?.knowledgeMode ?? (scope?.knowledgeModelIds || scope?.knowledgeModelId ? 'manual' : 'auto'),
        knowledgeModelId: scope?.knowledgeModelId,
        knowledgeModelIds: scope?.knowledgeModelIds,
        knowledgeSourceIds: scope?.knowledgeSourceIds,
        connectionIds: selected.length || scope?.connectionMode === 'none' ? selected : undefined,
    };
}

export function actorConnectionIds(metadata?: Record<string, unknown> | null): string[] | null {
    const ids = metadata?.allowedConnectionIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : null;
}

export function resolveKnowledgeAccess(scope: KnowledgeScope, authorized: string[] | null): KnowledgeAccess {
    const manual = scope.knowledgeMode === 'manual' || (!scope.knowledgeMode && Boolean(scope.knowledgeModelIds || scope.knowledgeModelId));
    const modelIds = manual ? getAnalysisKnowledgeModelIds(scope) : undefined;
    const selected = manual ? scope.knowledgeSourceIds : scope.connectionIds;
    const connectionIds = selected ? selected.filter(id => !authorized || authorized.includes(id)) : authorized;
    return {
        disabled: scope.knowledgeMode === 'none' || modelIds?.length === 0,
        modelId: modelIds?.length === 1 ? modelIds[0] : null,
        modelIds,
        connectionIds,
        authorizedSourceIds: manual ? connectionIds : authorized,
    };
}

export function allowsKnowledgeModel(access: KnowledgeAccess, modelId: string) {
    return !access.disabled && (!access.modelIds || access.modelIds.includes(modelId)) && (!access.modelId || access.modelId === modelId);
}

export function allowsKnowledge(access: KnowledgeAccess, modelId: string, connections: string[]) {
    const allowed = access.connectionIds;
    return allowsKnowledgeModel(access, modelId) && (!allowed || (connections.length > 0 && connections.every(id => allowed.includes(id))));
}
