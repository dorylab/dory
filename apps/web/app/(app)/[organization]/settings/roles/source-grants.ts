import type { SourcePolicy, SourceRule } from '@dory/shared/types/source-scope';

export const targetKinds = ['connectionIds', 'environments', 'tagIds'] as const;
export type TargetKind = (typeof targetKinds)[number];

export function grantFor(kind: TargetKind, id: string, level: SourceRule['level']): SourceRule {
    return { connectionIds: [], environments: [], tagIds: [], level, [kind]: [id] };
}

export function singleKind(rule: SourceRule) {
    const kinds = targetKinds.filter(kind => rule[kind].length);
    return kinds.length === 1 ? kinds[0] : undefined;
}

// One row per object. Existing intersections remain indivisible.
export function grantRows(policy: SourcePolicy): SourceRule[] {
    if (policy.mode !== 'rules') return [];
    const rows = new Map<string, SourceRule>();
    for (const [index, rule] of policy.rules.entries()) {
        const kind = singleKind(rule);
        if (!kind) {
            rows.set('legacy:' + index, rule);
            continue;
        }
        for (const id of rule[kind]) {
            const key = JSON.stringify([kind, id]);
            if (rows.get(key)?.level !== 'write') rows.set(key, grantFor(kind, id, rule.level));
        }
    }
    return [...rows.values()];
}

export function policyFromGrants(all: boolean, rows: SourceRule[]): SourcePolicy {
    if (all) return { mode: 'all' };
    if (!rows.length) return { mode: 'none' };
    const rules: SourceRule[] = [];
    const groups = new Map<string, SourceRule>();
    for (const row of rows) {
        const kind = singleKind(row);
        if (!kind) {
            rules.push(row);
            continue;
        }
        const key = kind + row.level;
        let group = groups.get(key);
        // The policy API accepts up to 500 object IDs in a single selector.
        if (!group || group[kind].length >= 500) {
            group = grantFor(kind, row[kind][0], row.level);
            groups.set(key, group);
            rules.push(group);
        } else {
            group[kind].push(row[kind][0]);
        }
    }
    return { mode: 'rules', rules };
}
