import type { LocalFileRelationManifest } from '@dory/shared/types/local-files';

// Moving a file changes its path, but a selected sheet or a single-file
// relation should keep its SQL name. Do not opt in to newly added sheets.
export function matchSavedRelations(inspected: LocalFileRelationManifest[], saved: LocalFileRelationManifest[]) {
    const selected = new Set<string>();
    const bySheet = new Map(saved.map(relation => [relation.sheetName, relation]));
    const relations = inspected.map(relation => {
        const previous = bySheet.get(relation.sheetName);
        if (previous) {
            selected.add(previous.relationName);
            return { ...relation, relationName: previous.relationName, mode: previous.mode };
        }
        if (!saved.length) selected.add(relation.relationName);
        return relation;
    });
    return { relations, selected };
}
