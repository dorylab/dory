export const sourceEnvironments = ['dev', 'staging', 'prod', 'personal', 'shared'] as const;
export type SourceRule = { level: 'read' | 'write'; connectionIds: string[]; environments: string[]; tagIds: string[] };
export type SourcePolicy = { mode: 'none' | 'all' } | { mode: 'rules'; rules: SourceRule[] };
export type SourceDescriptor = { id: string; name: string; environment: string | null; tagIds: string[] };
export type SourceScope = { read: string[]; write: string[] };
export type SourceDirectory = { sources: (SourceDescriptor & { type: string })[]; tags: { id: string; name: string }[] };

export function sourceLevel(policy: SourcePolicy, source: SourceDescriptor): 'none' | 'read' | 'write' {
    if (policy.mode !== 'rules') return policy.mode === 'all' ? 'write' : 'none';
    let level: 'none' | 'read' = 'none';
    for (const rule of policy.rules) {
        if (!rule.connectionIds.length && !rule.environments.length && !rule.tagIds.length) continue;
        if (rule.connectionIds.length && !rule.connectionIds.includes(source.id)) continue;
        if (rule.environments.length && !rule.environments.includes(source.environment ?? '')) continue;
        if (rule.tagIds.length && !rule.tagIds.some(id => source.tagIds.includes(id))) continue;
        if (rule.level === 'write') return 'write';
        level = 'read';
    }
    return level;
}

export function resolveSourceScope(policy: SourcePolicy, sources: SourceDescriptor[]): SourceScope | null {
    if (policy.mode === 'all') return null;
    const scope: SourceScope = { read: [], write: [] };
    for (const source of sources) {
        const level = sourceLevel(policy, source);
        if (level !== 'none') scope.read.push(source.id);
        if (level === 'write') scope.write.push(source.id);
    }
    return scope;
}

export function coversSourcePolicy(actor: SourcePolicy, target: SourcePolicy) {
    if (actor.mode === 'all' || target.mode === 'none') return true;
    if (actor.mode !== 'rules' || target.mode !== 'rules') return false;
    // Compare selectors, so that a newly added or retagged source cannot expand a delegation.
    return target.rules.every(child =>
        actor.rules.some(
            parent =>
                (child.level === 'read' || parent.level === 'write') &&
                (['connectionIds', 'environments', 'tagIds'] as const).every(
                    key => !parent[key].length || (child[key].length > 0 && child[key].every(id => parent[key].includes(id))),
                ),
        ),
    );
}

export function includesSources(scope: SourceScope | null | undefined, ids: (string | null | undefined)[], level: 'read' | 'write' = 'read') {
    return !scope || (ids.length > 0 && ids.every(id => typeof id === 'string' && scope[level].includes(id)));
}
