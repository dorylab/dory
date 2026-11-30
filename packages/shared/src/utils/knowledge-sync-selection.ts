export type SyncEntry = { id: string; name: string; kind: 'folder' | 'file' };
export type SyncRule = Pick<SyncEntry, 'id' | 'kind'> & { include: boolean; ancestors: string[] };

export const wholeFolder: SyncRule[] = [{ id: '', kind: 'folder', include: true, ancestors: [] }];

export function pathAncestors(path: string): string[] {
    if (!path) return [];
    const parents = [''];
    let offset = path.indexOf('/');
    while (offset !== -1) {
        parents.push(path.slice(0, offset));
        offset = path.indexOf('/', offset + 1);
    }
    return parents;
}

export function selectionIndex(rules: SyncRule[]) {
    const explicit = new Map(rules.map(rule => [rule.id, rule]));
    const branches = new Set(rules.flatMap(rule => rule.ancestors));
    const includedBranches = new Set(rules.filter(rule => rule.include).flatMap(rule => rule.ancestors));
    function included(id: string, ancestors: string[], kind: SyncEntry['kind']) {
        const own = explicit.get(id);
        if (own?.kind === kind) return own.include;
        for (let i = ancestors.length - 1; i >= 0; i--) {
            const parent = explicit.get(ancestors[i]);
            if (parent?.kind === 'folder') return parent.include;
        }
        return false;
    }
    return { included, branches, includedBranches };
}

export function toggleSelection(rules: SyncRule[], entry: SyncEntry, ancestors: string[], include: boolean): SyncRule[] {
    const next = rules.filter(rule => rule.id !== entry.id && !rule.ancestors.includes(entry.id));
    if (selectionIndex(next).included(entry.id, ancestors, entry.kind) !== include) next.push({ id: entry.id, kind: entry.kind, ancestors, include });
    return next;
}

export function selectionShrank(previous: SyncRule[], next: SyncRule[]) {
    const before = selectionIndex(previous);
    const after = selectionIndex(next);
    return [...previous, ...next].some(rule => before.included(rule.id, rule.ancestors, rule.kind) && !after.included(rule.id, rule.ancestors, rule.kind));
}
